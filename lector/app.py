"""
Lector local de libros — Mi Biblioteca
Lee el ISBN (código de barras o impreso) y el texto de la portada, sin IA, tokens ni pagos.
No sale a internet: los datos del catálogo (Open Library / Google Books) los busca la API
de Node con el ISBN o con el título leído aquí.

  POST /leer   (multipart, campo "foto")  -> { metodo, isbn, leido: { titulo, autor, lineas }, ms }
  GET  /salud                              -> estado y memoria usada

Basado en el lector «lector-libros» (zxing-cpp + RapidOCR).
"""
import io, os, re, time, threading, unicodedata, resource

import numpy as np
from PIL import Image, ImageOps
import zxingcpp
from fastapi import FastAPI, UploadFile, File, HTTPException

# ---------- configuración (variables de entorno) ----------
LADO_OCR    = int(os.getenv("LADO_MAX", "1024"))    # la foto se reduce a esto para el OCR (menos RAM)
LADO_BARRAS = int(os.getenv("LADO_BARRAS", "3000"))  # el código de barras se busca casi a tamaño real
HILOS       = int(os.getenv("HILOS", "2"))           # núcleos para el OCR
OCIO_SEG    = int(os.getenv("DESCARGAR_OCR_TRAS", "600"))  # libera el OCR si no se usa
MAX_BYTES   = 15 * 1024 * 1024

app = FastAPI(title="Lector local de libros", docs_url=None, redoc_url=None, openapi_url=None)

# ---------- OCR con carga perezosa (solo ocupa RAM cuando se usa) ----------
_ocr, _ocr_uso, _ocr_lock = None, 0.0, threading.Lock()

def ocr():
    global _ocr, _ocr_uso
    with _ocr_lock:
        if _ocr is None:
            from rapidocr_onnxruntime import RapidOCR
            _ocr = RapidOCR(intra_op_num_threads=HILOS, inter_op_num_threads=1)
        _ocr_uso = time.time()
        return _ocr

def _vigilante():
    global _ocr
    while True:
        time.sleep(60)
        with _ocr_lock:
            if _ocr is not None and time.time() - _ocr_uso > OCIO_SEG:
                _ocr = None
threading.Thread(target=_vigilante, daemon=True).start()

# Una lectura a la vez: con 2 GB de RAM es mejor esperar que cargar dos OCR en paralelo
_turno = threading.Lock()

# ---------- ISBN ----------
def isbn13_valido(s: str) -> bool:
    if not re.fullmatch(r"97[89]\d{10}", s):
        return False
    suma = sum(int(d) * (1 if i % 2 == 0 else 3) for i, d in enumerate(s[:12]))
    return (10 - suma % 10) % 10 == int(s[12])

def isbn10_a_13(s: str):
    s = s.upper()
    if not re.fullmatch(r"\d{9}[\dX]", s):
        return None
    suma = sum((10 - i) * (10 if c == "X" else int(c)) for i, c in enumerate(s))
    if suma % 11:
        return None
    base = "978" + s[:9]
    control = (10 - sum(int(d) * (1 if i % 2 == 0 else 3) for i, d in enumerate(base)) % 10) % 10
    return base + str(control)

def leer_isbn_barras(img: Image.Image):
    """Código de barras EAN-13 (978/979). Se busca con buena resolución: en una foto
    a mano el código ocupa poco y reducido a 1280 px ya no se lee."""
    gris = ImageOps.grayscale(img)
    if max(gris.size) > LADO_BARRAS:
        gris.thumbnail((LADO_BARRAS, LADO_BARRAS))
    for variante in (gris, ImageOps.autocontrast(gris)):
        for r in zxingcpp.read_barcodes(variante):
            t = re.sub(r"\D", "", r.text)
            if isbn13_valido(t):
                return t
    return None

def isbn_en_texto(lineas):
    """ISBN impreso (p. ej. «ISBN-13: 978-958-42-5843-4»), validado por su dígito de control."""
    texto = " ".join(l["texto"] for l in lineas)
    for m in re.finditer(r"97[89](?:[\s\-]?\d){10}", texto):
        d = re.sub(r"\D", "", m.group(0))
        if isbn13_valido(d):
            return d
    for m in re.finditer(r"ISBN(?:-?10)?\s*:?\s*((?:\d[\s\-]?){9}[\dXx])", texto, re.I):
        d = isbn10_a_13(re.sub(r"[\s\-]", "", m.group(1)))
        if d:
            return d
    return None

# ---------- portada ----------
def limpiar(t: str) -> str:
    t = unicodedata.normalize("NFC", t)
    t = "".join(c for c in t if c.isascii() or unicodedata.category(c)[0] in "LNPZ" and ord(c) < 0x250)
    return re.sub(r"\s+", " ", t).strip(" .,-|_")

# Sellos editoriales y textos de cubierta que suelen ser grandes pero no son el título
MARCAS = re.compile(
    r"^(booket|planeta|paid[oó]s|cr[ií]tica|debolsillo|de bolsillo|alfaguara|anagrama|tusquets|salamandra|"
    r"seix barral|destino|espasa|ariel|rba|bbc|penguin|random house|vintage|taurus|sudamericana|"
    r"plaza\s*&?\s*jan[eé]s|ediciones b|emec[eé]|siruela|akal|c[aá]tedra|alianza|austral|debate|"
    r"grijalbo|lumen|norma|panamericana|santillana|sm|edhasa|minotauro|nova|timun mas|"
    r"editorial.*|ediciones.*|colecci[oó]n.*|biblioteca.*)$", re.I)
RUIDO = re.compile(r"(editorial|edici[oó]n|novela|bestseller|best seller|millones|premio|pr[oó]logo|traducci|"
                   r"ejemplares|vendidos|autor de|autora de|isbn)", re.I)

def leer_texto(img: Image.Image):
    chica = img.copy()
    chica.thumbnail((LADO_OCR, LADO_OCR))
    res, _ = ocr()(np.array(chica))
    lineas = []
    for caja, texto, conf in res or []:
        t = limpiar(texto)
        conf = float(conf)
        if len(t) < 2 or conf < 0.5:
            continue
        ys = [p[1] for p in caja]
        xs = [p[0] for p in caja]
        lineas.append({"texto": t, "alto": round(max(ys) - min(ys)), "ancho": round(max(xs) - min(xs)),
                       "y": round(min(ys)), "confianza": round(conf, 2)})
    return sorted(lineas, key=lambda l: l["y"])

def adivinar_titulo(lineas):
    """El título suele ser el texto más grande (sin contar el sello editorial);
    lo más grande que le sigue, con pocas palabras, suele ser el autor."""
    utiles = [l for l in lineas if not MARCAS.match(l["texto"]) and len(re.sub(r"\W", "", l["texto"])) >= 2]
    if not utiles:
        return None, None
    por_tamano = sorted(utiles, key=lambda l: -l["alto"])
    alto_max = por_tamano[0]["alto"]
    titulo_lineas = sorted([l for l in utiles if l["alto"] >= 0.7 * alto_max and not RUIDO.search(l["texto"])],
                           key=lambda l: l["y"])[:3]
    resto = [l for l in por_tamano if l not in titulo_lineas]
    autor = next((l["texto"] for l in resto if not RUIDO.search(l["texto"]) and not MARCAS.match(l["texto"])
                  and 1 <= len(l["texto"].split()) <= 5 and not re.search(r"\d", l["texto"])), None)
    titulo = " ".join(l["texto"] for l in titulo_lineas) or None
    return titulo, autor

def cargar_imagen(datos: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(datos))
    img.draft("RGB", (LADO_BARRAS, LADO_BARRAS))  # JPEG grandes: decodifica reducido (menos RAM)
    return ImageOps.exif_transpose(img).convert("RGB")

# ---------- API ----------
@app.post("/leer")
def leer(foto: UploadFile = File(...)):
    datos = foto.file.read(MAX_BYTES + 1)
    if len(datos) > MAX_BYTES:
        raise HTTPException(413, "Foto demasiado grande (máx. 15 MB)")
    try:
        img = cargar_imagen(datos)
    except Exception:
        raise HTTPException(400, "No pude abrir la imagen")
    t0 = time.time()
    with _turno:
        # 1) código de barras: exacto y casi sin costo
        isbn = leer_isbn_barras(img)
        if isbn:
            return {"metodo": "isbn", "isbn": isbn, "leido": None, "ms": round((time.time() - t0) * 1000)}
        # 2) texto impreso: ISBN escrito (exacto) o título y autor probables (el usuario confirma)
        lineas = leer_texto(img)
    isbn = isbn_en_texto(lineas)
    titulo, autor = adivinar_titulo(lineas)
    return {"metodo": "isbn_texto" if isbn else "texto", "isbn": isbn,
            "leido": {"titulo": titulo, "autor": autor, "lineas": [l["texto"] for l in lineas][:80]},
            "ms": round((time.time() - t0) * 1000)}

@app.get("/salud")
def salud():
    pico_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    return {"ok": True, "ocr_cargado": _ocr is not None, "ram_pico_mb": round(pico_mb)}
