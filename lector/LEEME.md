# Lector local de fotos

Lee el **ISBN** (código de barras o impreso) y el **texto de la portada** de una foto, sin IA,
sin tokens y sin salir a internet. Lo usa la API de Mi Biblioteca (`api/lector.js`); los datos
del libro los trae la API desde el catálogo abierto con el ISBN o el título leído.

- `POST /leer` (multipart, campo `foto`) →
  `{ "metodo": "isbn" | "isbn_texto" | "texto", "isbn": "978…" | null, "leido": { "titulo", "autor", "lineas": [] } | null, "ms": 0 }`
- `POST /lomos` (multipart, campo `foto` con un estante) →
  `{ "lomos": [{ "texto": "CARL SAGAN LOS DRAGONES DEL EDEN", "caja": { "x", "y", "w", "h" }, "confianza": 0.9 }], "ms": 0 }`
  Gira la foto 90° en los dos sentidos, lee el texto de cada lomo y da su caja (fracciones 0–1).
- `GET /salud` → `{ "ok": true, "ocr_cargado": false, "ram_pico_mb": 65 }`

| Variable | Por defecto | Para qué |
|---|---|---|
| `LADO_MAX` | 1024 | La foto se reduce a esto para leer el texto (más grande = más RAM) |
| `LADO_BARRAS` | 3000 | El código de barras se busca casi a tamaño real (reducido ya no se lee) |
| `LADO_LOMOS` | 1600 | Tamaño de la foto del estante para leer los lomos |
| `LADO_DETECCION` | 1024 | Dónde hay texto se busca en una copia de este tamaño (menos RAM); las letras se leen con la resolución completa |
| `HILOS` | 2 | Núcleos para leer el texto |
| `DESCARGAR_OCR_TRAS` | 600 | Segundos sin uso tras los que se libera el lector de texto |

Medido con fotos reales de libros: código de barras ~0,1 s y ~110 MB; texto 0,5–2,5 s; estante de
12 lomos ~2,5 s (los 12 leídos); pico de ~410 MB. Atiende una foto a la vez. Basado en «lector-libros» (zxing-cpp + RapidOCR).

Título y autor: el título es el bloque de texto más grande; si ese bloque es un nombre de persona
(`NOMBRES` en `app.py`) y hay otro texto que no lo es, se cambian. Es una suposición: la API la confirma
con el catálogo y, si no coincide y hay clave de IA, lee la portada con IA.

Limitación: el modelo de texto no reconoce tildes ni la ñ y a veces pega palabras; por eso, sin
ISBN, el usuario elige el libro entre los que ofrece el catálogo.
