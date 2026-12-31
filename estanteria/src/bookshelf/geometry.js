// Geometría física del libro.
// Conceptos tomados como referencia de comportamiento de mawise/bookshelf (MIT):
//   alto = ancho / relación de aspecto de la portada
//   grosor = k · páginas^0.6 (curva no lineal contenida)
// Reimplementado desde cero; ver NOTICE.md.

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** Ancho de portada de referencia (px). El resto escala a partir de aquí. */
export const BASE_COVER_WIDTH = 150;

/** Relación ancho/alto por defecto (libro de bolsillo ~ 2:3). */
export const DEFAULT_ASPECT = 2 / 3;

/** Alto del libro a partir de la relación de aspecto de su portada. */
export function bookHeight(coverWidth, aspect) {
  const a = clamp(Number(aspect) || DEFAULT_ASPECT, 0.5, 1.1);
  return Math.round(coverWidth / a);
}

/**
 * Grosor del lomo a partir del número de páginas.
 * Exponente 0.6: un libro de 600 págs. no es el doble de grueso que uno de 300
 * a ojo, y así los tomos gigantes no dominan el estante.
 */
export function bookThickness(pages, coverWidth) {
  const p = clamp(Number(pages) || 300, 24, 2000);
  const k = 0.85 * (coverWidth / 200);
  return Math.round(clamp(k * Math.pow(p, 0.6), 8, coverWidth * 0.42));
}

/** Calcula posiciones X de cada libro en el estante. */
export function layoutShelf(books, coverWidth, gap = 2) {
  let x = 0;
  let maxH = 0;
  const slots = books.map((b) => {
    const h = bookHeight(coverWidth, b.aspect);
    // con foto del lomo, el grosor sale de su proporción real; si no, de las páginas
    const t = b.spineAspect > 0.02 && b.spineAspect < 0.6
      ? Math.round(clamp(h * b.spineAspect, 8, coverWidth * 0.42))
      : bookThickness(b.pages, coverWidth);
    const slot = { id: b.id, x, width: t, height: h };
    x += t + gap;
    maxH = Math.max(maxH, h);
    return slot;
  });
  return { slots, totalWidth: Math.max(0, x - gap), maxHeight: maxH };
}

/**
 * Reparte los libros en filas: cuando el siguiente ya no cabe en rowWidth, pasa a una
 * fila nueva debajo. Cada slot lleva su X dentro de la fila (x) y el número de fila (row).
 */
export function layoutRows(books, coverWidth, rowWidth, gap = 2) {
  const { slots, maxHeight } = layoutShelf(books, coverWidth, gap);
  const rows = [];
  let start = 0;
  for (const s of slots) {
    if (!rows.length || s.x + s.width - start > rowWidth) {
      // un libro más ancho que la fila igual ocupa la suya
      rows.push([]);
      start = s.x;
    }
    rows[rows.length - 1].push({ ...s, x: s.x - start, row: rows.length - 1 });
  }
  return { rows, maxHeight };
}
