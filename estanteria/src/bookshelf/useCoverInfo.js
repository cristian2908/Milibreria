import { useEffect, useMemo, useState } from 'react';
import { sampleSpineColor, colorFromString, parseColor, readableText, contrast } from './color.js';

const cache = new Map();
const keyOf = (b) => `${b.cover || ''}|${b.spine || ''}|${b.spineColor || ''}|${b.spineInk || ''}|${b.title}`;

/**
 * Carga todas las portadas y devuelve { [id]: { aspect, spine, text, ready } }.
 * - aspect: ancho/alto real de la imagen (define el alto del libro)
 * - spine:  RGB del lomo (color manual > muestreo de la portada > hash del título)
 * - text:   color legible sobre ese lomo
 * Se calcula en el estante (no en cada libro) porque el alto de cada libro
 * afecta el layout de todo el estante.
 */
export function useCoverInfos(books) {
  const [infos, setInfos] = useState(() => initial(books));
  const signature = books.map(keyOf).join('§');

  useEffect(() => {
    let alive = true;
    setInfos(initial(books));
    books.forEach((book) => {
      const key = keyOf(book);
      if (cache.has(key)) return;
      loadInfo(book).then((info) => {
        cache.set(key, info);
        if (alive) setInfos((prev) => ({ ...prev, [book.id]: info }));
      });
    });
    return () => { alive = false; };
  }, [signature]);

  // Libros recién agregados aún no tienen entrada: usar caché o respaldo en el mismo render
  return useMemo(() => {
    const out = {};
    for (const b of books) out[b.id] = infos[b.id] || cache.get(keyOf(b)) || fallback(b);
    return out;
  }, [books, infos]);
}

function initial(books) {
  const out = {};
  for (const b of books) out[b.id] = cache.get(keyOf(b)) || fallback(b);
  return out;
}

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous'; // portadas de otro dominio necesitan CORS para leer el color
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function loadInfo(book) {
  const [img, lomo] = await Promise.all([loadImage(book.cover), loadImage(book.spine)]);
  // proporción real del lomo (ancho/alto) cuando hay foto del lomo: define el grosor
  const spineAspect = lomo && lomo.naturalHeight ? lomo.naturalWidth / lomo.naturalHeight : null;
  if (!img) return { ...fallback(book), spineAspect, ready: true, broken: !!book.cover };
  let spine = parseColor(book.spineColor);
  if (!spine) {
    try { spine = sampleSpineColor(img); } catch { spine = null; }
  }
  spine = spine || colorFromString(book.title);
  return {
    aspect: book.aspect || img.naturalWidth / img.naturalHeight,
    spine,
    spineAspect,
    text: tinta(book, spine),
    ready: true,
  };
}

function fallback(book) {
  const spine = parseColor(book.spineColor) || colorFromString(book.title);
  return { aspect: book.aspect, spine, text: tinta(book, spine), ready: false };
}

/** Color del texto: el del lomo original (si se guardó y se lee sobre el fondo) o uno legible. */
function tinta(book, spine) {
  const ink = parseColor(book.spineInk);
  return ink && contrast(ink, spine) >= 2.2 ? ink : readableText(spine);
}
