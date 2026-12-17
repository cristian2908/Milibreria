"""
Lector local de libros — Mi Biblioteca
Lee el ISBN (código de barras o impreso) y el texto de la portada, sin IA, tokens ni pagos.
No sale a internet: los datos del catálogo (Open Library / Google Books) los busca la API
de Node con el ISBN o con el título leído aquí.

  POST /leer   (multipart, campo "foto")  -> { metodo, isbn, leido: { titulo, autor, lineas }, ms }
  POST /lomos  (multipart, campo "foto")  -> { lomos: [{ texto, caja: {x,y,w,h}, confianza }], ms }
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
LADO_LOMOS  = int(os.getenv("LADO_LOMOS", "1600"))   # foto del estante: los títulos de los lomos son chicos
LADO_DET    = int(os.getenv("LADO_DETECCION", "1024"))  # dónde hay texto se busca en una copia de este tamaño (RAM);
                                                       # las letras se leen después con la resolución completa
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
            _ocr = RapidOCR(intra_op_num_threads=HILOS, inter_op_num_threads=1,
                            det_model_path=None, det_limit_side_len=LADO_DET, det_limit_type="max")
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

# ---------- lomos (foto del estante) ----------
def _lineas_giradas(img: Image.Image, sentido):
    """OCR con la foto girada 90°: el texto de los lomos queda horizontal.
    Devuelve cada línea con su posición en la foto ORIGINAL (fracciones 0–1):
    a..b a lo ancho del estante (eje x) y c..d a lo alto (eje y)."""
    r = img.transpose(Image.Transpose.ROTATE_270 if sentido == "horario" else Image.Transpose.ROTATE_90)
    res, _ = ocr()(np.array(r))
    W2, H2 = r.size
    out = []
    for caja, texto, conf in res or []:
        t, conf = limpiar(texto), float(conf)
        letras = len(re.sub(r"[^A-Za-zÀ-ÿ]", "", t))
        if conf < 0.6 or letras < 3 or MARCAS.match(t):
            continue
        xs = [p[0] / W2 for p in caja]; ys = [p[1] / H2 for p in caja]
        if sentido == "horario":    # (x, y) -> (H-1-y, x): y' = x, x' = 1 - y
            a, b, c, d = min(ys), max(ys), 1 - max(xs), 1 - min(xs)
        else:                       # (x, y) -> (y, W-1-x): y' = 1 - x, x' = y
            a, b, c, d = 1 - max(ys), 1 - min(ys), min(xs), max(xs)
        # una línea de lomo es angosta y larga (texto a lo largo del lomo)
        if (d - c) * img.size[1] < 1.5 * (b - a) * img.size[0]:
            continue
        out.append({"texto": t, "a": a, "b": b, "c": c, "d": d, "conf": conf, "letras": letras, "sentido": sentido})
    return out

def _franja_libros(gris: np.ndarray, x0: int, x1: int, y_txt0: int, y_txt1: int):
    """Alto de los libros: filas con muchos bordes verticales (separaciones entre lomos y letras).
    Arriba (pared) y abajo (tabla del estante) hay pocos. Siempre incluye el texto leído."""
    H = gris.shape[0]
    bloque = gris[:, max(0, x0):max(x0 + 2, x1)].astype(np.int16)
    perfil = np.abs(np.diff(bloque, axis=1)).mean(axis=1)
    k = max(3, H // 60)
    perfil = np.convolve(perfil, np.ones(k) / k, mode="same")
    nivel = 0.45 * float(np.median(perfil[y_txt0:y_txt1 + 1])) if y_txt1 > y_txt0 else 0
    top, bot = y_txt0, y_txt1
    while top > 0 and perfil[top - 1] >= nivel:
        top -= 1
    while bot < H - 1 and perfil[bot + 1] >= nivel:
        bot += 1
    margen = int(0.01 * H)
    return max(0, top - margen), min(H - 1, bot + margen)

def _franja_aprox(img: Image.Image):
    """Franja horizontal donde están los libros (antes del OCR, en una copia chica):
    la zona continua con más bordes verticales. Recortar ahí ahorra RAM y tiempo."""
    g = ImageOps.grayscale(img)
    g.thumbnail((800, 800))
    a = np.asarray(g).astype(np.int16)
    H = a.shape[0]
    perfil = np.abs(np.diff(a, axis=1)).mean(axis=1)
    k = max(3, H // 50)
    perfil = np.convolve(perfil, np.ones(k) / k, mode="same")
    pico = int(np.argmax(perfil))
    nivel = 0.5 * float(perfil[pico])
    top, bot = pico, pico
    while top > 0 and perfil[top - 1] >= nivel:
        top -= 1
    while bot < H - 1 and perfil[bot + 1] >= nivel:
        bot += 1
    margen = int(0.05 * H)
    top, bot = max(0, top - margen), min(H, bot + margen)
    if bot - top < 0.15 * H:
        return 0.0, 1.0
    return top / H, bot / H

def leer_lomos(img: Image.Image):
    f0, f1 = _franja_aprox(img)
    W, H = img.size
    zona = img.crop((0, int(f0 * H), W, int(f1 * H)))
    zona.thumbnail((LADO_LOMOS, LADO_LOMOS))
    lineas = _lineas_giradas(zona, "horario") + _lineas_giradas(zona, "antihorario")
    if not lineas:
        return []
    for l in lineas:  # de la franja a la foto completa (el ancho es el mismo)
        l["c"] = f0 + l["c"] * (f1 - f0)
        l["d"] = f0 + l["d"] * (f1 - f0)
    chica = img.copy()
    chica.thumbnail((LADO_LOMOS, LADO_LOMOS))
    # 1) agrupar por posición a lo ancho: líneas que se solapan son el mismo lomo
    lineas.sort(key=lambda l: (l["a"] + l["b"]) / 2)
    grupos = []
    for l in lineas:
        g = grupos[-1] if grupos else None
        if g and l["a"] < g["b"] - 0.25 * (l["b"] - l["a"]):
            g["lineas"].append(l); g["b"] = max(g["b"], l["b"]); g["a"] = min(g["a"], l["a"])
        else:
            grupos.append({"a": l["a"], "b": l["b"], "lineas": [l]})
    # 2) en cada lomo, el sentido de lectura que dio más letras (el otro suele ser ruido)
    lomos = []
    for g in grupos:
        por_sentido = {}
        for l in g["lineas"]:
            por_sentido.setdefault(l["sentido"], []).append(l)
        mejor = max(por_sentido.values(), key=lambda ls: sum(x["letras"] * x["conf"] for x in ls))
        mejor.sort(key=lambda x: (x["a"] + x["b"]) / 2 if x["sentido"] == "horario" else -(x["a"] + x["b"]) / 2)
        texto = " ".join(x["texto"] for x in mejor)
        conf = sum(x["conf"] for x in mejor) / len(mejor)
        lomos.append({"texto": texto, "a": min(x["a"] for x in mejor), "b": max(x["b"] for x in mejor),
                      "c": min(x["c"] for x in mejor), "d": max(x["d"] for x in mejor), "conf": conf})
    # 3) bordes de cada lomo: a mitad del espacio entre un texto y el siguiente
    for i, l in enumerate(lomos):
        izq = (lomos[i - 1]["b"] + l["a"]) / 2 if i > 0 else None
        der = (l["b"] + lomos[i + 1]["a"]) / 2 if i + 1 < len(lomos) else None
        medio_izq = (l["a"] - izq) if izq is not None else None
        medio_der = (der - l["b"]) if der is not None else None
        borde = medio_izq if medio_izq is not None else medio_der if medio_der is not None else (l["b"] - l["a"])
        l["x0"] = izq if izq is not None else max(0.0, l["a"] - (medio_der if medio_der is not None else borde))
        l["x1"] = der if der is not None else min(1.0, l["b"] + (medio_izq if medio_izq is not None else borde))
    # 4) alto de los libros (franja común a todo el estante)
    gris = np.asarray(ImageOps.grayscale(chica))
    H, W = gris.shape
    y0, y1 = _franja_libros(gris, int(lomos[0]["x0"] * W), int(lomos[-1]["x1"] * W),
                            int(min(l["c"] for l in lomos) * H), int(max(l["d"] for l in lomos) * H))
    return [{
        "texto": l["texto"],
        "caja": {"x": round(l["x0"], 4), "y": round(y0 / H, 4), "w": round(l["x1"] - l["x0"], 4), "h": round((y1 - y0) / H, 4)},
        "confianza": round(l["conf"], 2),
    } for l in lomos]

@app.post("/lomos")
def lomos(foto: UploadFile = File(...)):
    datos = foto.file.read(MAX_BYTES + 1)
    if len(datos) > MAX_BYTES:
        raise HTTPException(413, "Foto demasiado grande (máx. 15 MB)")
    try:
        img = cargar_imagen(datos)
    except Exception:
        raise HTTPException(400, "No pude abrir la imagen")
    t0 = time.time()
    with _turno:
        out = leer_lomos(img)
    return {"lomos": out[:60], "ms": round((time.time() - t0) * 1000)}

@app.get("/salud")
def salud():
    pico_mb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    return {"ok": True, "ocr_cargado": _ocr is not None, "ram_pico_mb": round(pico_mb)}
