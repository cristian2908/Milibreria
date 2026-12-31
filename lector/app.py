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
    r"editorial.*|ediciones.*|colecci[oó]n.*|biblioteca.*|\w+ editorial|universidad.*|"
    r"muy|interesant\w*|muy interesant\w*)$", re.I)
RUIDO = re.compile(r"(editorial|edici[oó]n|novela|bestseller|best seller|millones|premio|pr[oó]logo|traducci|"
                   r"ejemplares|vendidos|autor de|autora de|isbn)", re.I)

def _lado(p, q):
    return ((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2) ** 0.5

def en_renglones(trozos):
    """El OCR parte un renglón en varios trozos («Cien» · «años»): se juntan los que están
    a la misma altura y tienen un tamaño parecido, de izquierda a derecha."""
    renglones = []
    for t in sorted(trozos, key=lambda t: t["y"] + t["alto"] / 2):
        centro = t["y"] + t["alto"] / 2
        for r in [] if MARCAS.match(t["texto"]) else renglones:  # el sello no se junta con el autor
            u = r[-1]
            if (not MARCAS.match(u["texto"]) and abs(centro - (u["y"] + u["alto"] / 2)) < 0.5 * min(t["alto"], u["alto"])
                    and min(t["alto"], u["alto"]) >= 0.55 * max(t["alto"], u["alto"])):
                r.append(t)
                break
        else:
            renglones.append([t])
    out = []
    for r in renglones:
        r.sort(key=lambda t: t["x"])
        x, y = min(t["x"] for t in r), min(t["y"] for t in r)
        out.append({"texto": " ".join(t["texto"] for t in r), "alto": max(t["alto"] for t in r),
                    "ancho": max(t["x"] + t["ancho"] for t in r) - x, "x": x, "y": y,
                    "confianza": min(t["confianza"] for t in r)})
    return sorted(out, key=lambda l: l["y"])

def leer_texto(img: Image.Image):
    chica = img.copy()
    chica.thumbnail((LADO_OCR, LADO_OCR))
    res, _ = ocr()(np.array(chica))
    trozos = []
    for caja, texto, conf in res or []:
        t = limpiar(texto)
        conf = float(conf)
        if len(t) < 2 or conf < 0.5:
            continue
        # alto de la letra: el lado de la caja, no su sombra vertical (con la foto torcida,
        # un renglón largo parecería mucho más alto de lo que es)
        alto = (_lado(caja[0], caja[3]) + _lado(caja[1], caja[2])) / 2
        ys = [p[1] for p in caja]
        xs = [p[0] for p in caja]
        trozos.append({"texto": t, "alto": round(alto), "ancho": round(max(xs) - min(xs)), "x": round(min(xs)),
                       "y": round(sum(ys) / 4 - alto / 2), "confianza": round(conf, 2)})
    return en_renglones(trozos)

# Nombres de pila frecuentes en autores: distinguen «STEPHEN KING» del título cuando el
# nombre está impreso más grande. Sin tildes, porque el lector no las reconoce.
NOMBRES = set("""
adam adolfo agatha agustin alan albert alberto aldous alejandra alejandro alex alexander alexandre alfonso alfredo alice
alvaro amy ana andrea andres andrew angela angeles anna anne anthony antoine anton antonio arthur arturo arundhati augusto
barbara beatriz benito benjamin bernardo bill brandon brian camila camilo carl carla carlos carmen carolina cesar charles
charlotte chris christopher clara claudia cormac cristina dan daniel daniela dante david deepak diana diego donna dolores
douglas edgar eduardo elena elizabeth elvira emily emma emilio enrique eric erich ernest ernesto erwin esther eva federico felipe
fernanda fernando fiodor florencia francisco frank franz frederic friedrich gabriel gabriela george georges gerardo gioconda
gonzalo graciela guillermo gustavo haruki hector helen henry herman hermann hernan horacio hugo ian ignacio irene isaac
isabel italo jack jaime james jane javier jean jennifer jesus joan joanne joaquin joel john jonathan jordan jorge jose joseph
juan juana jules julia julian julio karen karl katherine kate ken laura laurence leila leo leon leonardo lewis lisa louis
luis luisa manuel marcel marcela marco marcos margaret maria mariana mario mark marta martin mary mateo matt matthew mauricio
mempo michael michel miguel milan monica nicolas nora octavio oliver oscar pablo patricia patrick paul paula paulina paulo
pedro peter philip pilar rafael ramon ray raymond ricardo richard robert roberto robin rodrigo roger rosa rosario salman
samanta samuel santiago sara sarah sergio sigmund silvia simon simone sofia stefan stephen steve steven susan susana suzanne
teresa thomas tomas toni truman umberto ursula valeria vicente victor victoria viktor virginia vladimir walter william yuval
""".split())
PARTICULAS = {"de", "del", "la", "las", "los", "von", "van", "da", "di", "y", "e"}

def _plano(t):
    t = unicodedata.normalize("NFD", t)
    return "".join(c for c in t if unicodedata.category(c) != "Mn").lower()

def separar_nombre(texto):
    """Espacios que el OCR se come en los nombres: «ISAACASIMOV», «JOAQUINM FUSTER», «C.Patterson»."""
    t = re.sub(r"([A-Z]\.)(?=[^\W\d_]{2})", r"\1 ", texto)      # C.Patterson
    t = re.sub(r"^([A-Z][a-zà-ÿ]+)(?=[A-Z]\.? )", r"\1 ", t)   # JamesD. Watson
    primera, _, resto = t.partition(" ")
    p = _plano(primera)
    if p.isalpha() and p not in NOMBRES:
        nombre = max((n for n in NOMBRES if len(n) >= 5 and p.startswith(n)), key=len, default=None)
        sobra = len(p) - len(nombre) if nombre else 0
        if (sobra == 1 and primera[-1].isupper() and (resto or len(nombre) >= 6)) or (sobra >= 4 and not resto):
            t = f"{primera[:len(nombre)]} {primera[len(nombre):]}" + (f" {resto}" if resto else "")
    return t

def parece_nombre(texto):
    """«Gabriel García Márquez», «J. K. Rowling»: 2 a 5 palabras sin cifras que empiezan por un
    nombre de pila o una inicial. «Pedro Páramo» también lo parece: por eso solo decide si el
    otro texto no lo parece."""
    if re.search(r"\d", texto):
        return False
    texto = separar_nombre(texto)
    crudas = texto.split()
    palabras = re.findall(r"[a-zñ]+", _plano(texto))
    if not 2 <= len(palabras) <= 6 or palabras[-1] in PARTICULAS:
        return False
    inicial = re.match(r"[A-Z]\.", crudas[0]) is not None
    if palabras[0] not in NOMBRES and not inicial:
        return False
    # las partículas van en minúscula y antes de un apellido; «el», «un», «que»… no son de un nombre
    return not any(p in {"el", "un", "una", "que", "en", "con", "al", "the", "of", "and"} for p in palabras)

def en_bloques(renglones):
    """Renglones seguidos, de tamaño parecido y sin mucho aire entre ellos, son un mismo texto."""
    bloques = []
    for l in renglones:
        u = bloques[-1][-1] if bloques else None
        if u and len(bloques[-1]) < 5:
            chico, grande = sorted((l["alto"], u["alto"]))
            # «STEPHEN» o «JOAQUÍN M.» se completan con el apellido del renglón de abajo
            previo = " ".join(x["texto"] for x in bloques[-1])
            # el autor y el título no se mezclan aunque estén juntos y del mismo tamaño
            falta_apellido = len(l["texto"].split()) == 1 and (
                _plano(previo) in NOMBRES or (parece_nombre(previo) and len(separar_nombre(previo).split()[-1].rstrip(".")) == 1))
            if not falta_apellido and parece_nombre(previo) != parece_nombre(l["texto"]):
                bloques.append([l])
                continue
            # «NEUROCIENCIA» / «Los cimientos cerebrales…»: de mayúsculas a minúsculas empieza el subtítulo
            subtitulo = u["texto"].isupper() and re.match(r"[A-ZÀ-Þ][a-zà-ÿ]|[A-ZÀ-Þ] [a-z]", l["texto"])
            if chico >= 0.6 * grande and not subtitulo and l["y"] - (u["y"] + u["alto"]) < 0.9 * grande:
                bloques[-1].append(l)
                continue
        bloques.append([l])
    return [{"texto": " ".join(l["texto"] for l in b), "alto": max(l["alto"] for l in b)} for b in bloques]

def unir_nombre_partido(renglones):
    """«STEPHEN» / título / «HAWKING»: el nombre y el apellido, del mismo tamaño, rodean al título."""
    if any(parece_nombre(l["texto"]) for l in renglones):
        return renglones
    for i, l in enumerate(renglones):
        if _plano(l["texto"]) not in NOMBRES:
            continue
        for otro in renglones[i + 2:i + 5]:
            if len(otro["texto"].split()) == 1 and abs(otro["alto"] - l["alto"]) <= 0.15 * l["alto"]:
                junto = {**l, "texto": f"{l['texto']} {otro['texto']}"}
                return [junto if x is l else x for x in renglones if x is not otro]
    return renglones

def adivinar_titulo(lineas):
    """El título suele ser el texto más grande (sin contar el sello editorial) y el autor,
    un nombre de persona; si el nombre está más grande que el título, se cambian."""
    utiles = [l for l in lineas if not MARCAS.match(l["texto"]) and not RUIDO.search(l["texto"])
              and len(re.sub(r"\W", "", l["texto"])) >= 2]
    bloques = sorted(en_bloques(unir_nombre_partido(utiles)), key=lambda b: -b["alto"])
    if not bloques:
        return None, None
    titulo = bloques[0]
    if parece_nombre(titulo["texto"]):
        # dos palabras con mayúscula («Lev Tolstói») pueden ser un autor que no está en la lista
        otro = next((b for b in bloques[1:] if not parece_nombre(b["texto"]) and b["alto"] >= 0.35 * titulo["alto"]
                     and not re.fullmatch(r"[^\W\d_][\w.'-]* [^\W\d_a-zà-ÿ][\w.'-]*", b["texto"])), None)
        # «Pedro Páramo» con «Juan Rulfo» debajo: hay otro nombre, así que el grande es el título
        if otro and not any(parece_nombre(b["texto"]) for b in bloques[1:]):
            return otro["texto"], separar_nombre(titulo["texto"])
    resto = [b for b in bloques[1:] if not re.search(r"\d", b["texto"])]
    autor = next((b for b in resto if parece_nombre(b["texto"])), None) or \
        next((b for b in resto if 1 <= len(b["texto"].split()) <= 5), None)
    return titulo["texto"], separar_nombre(autor["texto"]) if autor else None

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
