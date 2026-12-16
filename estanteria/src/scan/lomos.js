// Lectura de VARIOS libros a partir de una sola foto de la repisa (vista de lomos).
// La misma instrucción y la misma limpieza están copiadas en api/estanteria-routes.js (mantener iguales).

export const LOMOS_PROMPT = `Eres el asistente de catalogación de una biblioteca personal.
Recibes UNA foto de una repisa o estantería con varios libros vistos por el LOMO.
Identifica cada lomo, de izquierda a derecha (si hay varias repisas, de la de arriba a la de abajo), y responde SOLO con un objeto JSON, sin texto adicional:

{
  "libros": [
    {
      "titulo": string | null,      // como está impreso en el lomo; null si no se lee
      "autor": string | null,       // solo si está impreso en el lomo
      "editorial": string | null,   // solo si su nombre está impreso en el lomo
      "texto_lomo": string,         // TODO el texto legible de ese lomo, tal cual, en orden
      "legible": "si" | "parcial" | "no",
      "caja": {"x": n, "y": n, "w": n, "h": n} | null   // rectángulo del lomo en la foto, valores 0–1 desde la esquina superior izquierda
    }
  ],
  "lomos_contados": number          // cuántos lomos de libro ves en total, también los que no se leen
}

Reglas:
- No inventes ni completes con lo que sepas del libro: si el autor no está impreso en el lomo, usa null aunque lo conozcas.
- Si un lomo no se puede leer (borroso, tapado, muy delgado o con reflejo), inclúyelo igual con "legible": "no" y "titulo": null, para que el usuario le tome una foto aparte.
- No incluyas objetos que no sean libros.
- Máximo 80 libros.`;

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const LEGIBLE = ['si', 'parcial', 'no'];

/** ¿Las palabras de `campo` están impresas en el lomo? (80 % de las palabras de 3+ letras) */
export function enLomo(campo, textoLomo) {
  const c = fold(campo).replace(/[^a-z0-9ñ ]+/g, ' ').trim();
  const t = fold(textoLomo).replace(/[^a-z0-9ñ ]+/g, ' ');
  if (!c || !t.trim()) return false;
  const palabras = c.match(/[a-z0-9ñ]{3,}/g);
  if (!palabras) return t.replace(/\s+/g, '').includes(c.replace(/\s+/g, ''));
  const set = new Set(t.match(/[a-z0-9ñ]{2,}/g) || []);
  return palabras.filter((w) => set.has(w)).length / palabras.length >= 0.8;
}

function txt(v, max) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) || null : null;
}

/** Rectángulo de un lomo (puede ser muy delgado). */
export function cajaLomo(b) {
  if (!b || typeof b !== 'object') return null;
  const n = (v) => Number(v);
  const box = { x: n(b.x), y: n(b.y), w: n(b.w), h: n(b.h) };
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return null;
  box.x = Math.min(1, Math.max(0, box.x)); box.y = Math.min(1, Math.max(0, box.y));
  box.w = Math.min(box.w, 1 - box.x); box.h = Math.min(box.h, 1 - box.y);
  return box.w >= 0.004 && box.h >= 0.02 ? box : null;
}

/**
 * Limpia la respuesta del modelo. Autor y editorial que no aparecen en el texto del lomo
 * se descartan (vienen de lo que el modelo "sabe", no de la foto); un título que no
 * coincide con el lomo queda marcado para revisar.
 */
export function limpiarLomos(raw) {
  const lista = Array.isArray(raw?.libros) ? raw.libros.slice(0, 80) : [];
  const libros = lista.map((l, i) => {
    const texto = txt(l?.texto_lomo, 400) || '';
    let legible = LEGIBLE.includes(l?.legible) ? l.legible : 'parcial';
    let titulo = legible === 'no' ? null : txt(l?.titulo, 300);
    let autor = txt(l?.autor, 300);
    let editorial = txt(l?.editorial, 200);
    let revisar = false;
    if (autor && !enLomo(autor, texto)) autor = null;
    if (editorial && !enLomo(editorial, texto)) editorial = null;
    if (titulo && !enLomo(titulo, texto)) { revisar = true; if (legible === 'si') legible = 'parcial'; }
    if (!titulo) legible = 'no';
    return { pos: i, titulo, autor, editorial, texto_lomo: texto || null, legible, revisar, caja: cajaLomo(l?.caja) };
  });
  const contados = Number(raw?.lomos_contados);
  return {
    libros,
    lomos_contados: Number.isFinite(contados) && contados >= libros.length ? Math.round(contados) : libros.length,
  };
}

export function parseLomos(text) {
  if (text && typeof text === 'object') return limpiarLomos(text);
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('Respuesta sin JSON');
  return limpiarLomos(JSON.parse(s.slice(a, b + 1)));
}

/** Recorta un lomo de la foto: miniatura + color promedio (#rrggbb) para pintar el lomo 3D. */
export function recorteLomo(img, caja, alto = 150) {
  if (!caja || typeof document === 'undefined') return { thumb: '', color: '' };
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const sx = caja.x * iw, sy = caja.y * ih, sw = Math.max(1, caja.w * iw), sh = Math.max(1, caja.h * ih);
  const s = alto / Math.max(sw, sh);
  const w = Math.max(4, Math.round(sw * s)), h = Math.max(4, Math.round(sh * s));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  let color = '';
  try {
    // franja central (evita sombras de los bordes); se ignoran píxeles casi blancos o negros (texto)
    const x0 = Math.floor(w * 0.2), x1 = Math.max(x0 + 1, Math.ceil(w * 0.8));
    const d = ctx.getImageData(x0, 0, x1 - x0, h).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = d[i] + d[i + 1] + d[i + 2];
      if (l < 45 || l > 720) continue;
      r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
    }
    if (n > 10) color = '#' + [r, g, b].map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('');
  } catch { /* imagen sin permiso de lectura */ }
  return { thumb: cv.toDataURL('image/jpeg', 0.8), color };
}
