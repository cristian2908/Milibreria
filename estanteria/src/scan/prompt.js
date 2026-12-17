// Instrucciones para leer un libro a partir de las fotos de su portada y contraportada.
// La misma instrucción se usa en el servidor (api/estanteria-routes.js).
import { completarDesdeTexto } from './completar.js';
import { extraerJson } from './json.js';
import { isbnValido } from './completar.js';
import { normalizeSpineBox } from './lomos.js';

export const SCAN_PROMPT = `Eres el asistente de catalogación de una biblioteca personal.
Recibes la foto de la PORTADA de un libro (imagen 1) y, si existe, la de su CONTRAPORTADA (imagen 2).
Lee lo que está impreso y responde SOLO con un objeto JSON, sin texto adicional, con estas claves:

{
  "titulo": string,                 // título tal como aparece, sin subtítulo si es muy largo
  "subtitulo": string | null,
  "autor": string,                  // autores separados por ", "
  "editorial": string | null,
  "isbn": string | null,            // solo dígitos y X, si se ve (ISBN-13 preferido)
  "paginas": number | null,         // solo si está impreso; no lo inventes
  "idioma": string | null,          // "es", "en", ...
  "descripcion": string | null,     // COPIA LITERAL del texto de presentación de la contraportada (el párrafo o los párrafos principales), tal como está impreso: sin resumir, reescribir, traducir ni agregar nada; si pasa de 700 caracteres, corta al final de una frase; si no hay contraportada o no tiene texto legible, null
  "recorte_portada": {"x": n, "y": n, "w": n, "h": n} | null,        // rectángulo del libro dentro de la imagen 1, valores 0–1 desde la esquina superior izquierda
  "recorte_contraportada": {"x": n, "y": n, "w": n, "h": n} | null,  // igual para la imagen 2
  "categorias": string[],          // 1 a 3 categorías de la lista dada; crea una nueva solo si ninguna sirve
  "confianza": "alta" | "media" | "baja",
  "texto_visible": string           // TODO el texto legible de las fotos, en orden de lectura, sin omitir textos pequeños (ISBN, editorial, colección); máx. 2000 caracteres
}

Reglas: no inventes datos que no se vean ni completes con lo que sepas del libro; usa null. Si la foto ya está recortada al libro, el recorte es {"x":0,"y":0,"w":1,"h":1}.`;

/** Agrega al prompt las categorías que ya existen en la biblioteca */
export function buildScanPrompt(categories = [], hasBack = false, lang = 'es') {
  return SCAN_PROMPT +
    `\n\nCategorías existentes: ${categories.length ? categories.join(' | ') : '(ninguna)'}.` +
    `\nImágenes adjuntas: ${hasBack ? 'portada y contraportada' : 'solo portada'}.`;
}

/** Extrae el JSON (aunque venga envuelto o cortado) y valida ISBN y páginas. */
export function parseScan(text) {
  return completarDesdeTexto(extraerJson(text));
}

// ── Foto del estante: varios libros por sus lomos ─────────────────────
// La misma instrucción se usa en el servidor (api/estanteria-routes.js, SHELF_PROMPT).
export const SHELF_PROMPT = `Eres el asistente de catalogación de una biblioteca personal.
Recibes UNA foto de un estante o de una pila de libros en la que se ven los LOMOS.
Lee cada lomo y responde SOLO con un objeto JSON, sin texto adicional:

{
  "libros": [
    {
      "titulo": string,                          // tal como está impreso en el lomo
      "autor": string | null,                    // como aparece en el lomo; null si no se ve
      "editorial": string | null,                // nombre o logo legible de la editorial; null si no se ve
      "caja": {"x": n, "y": n, "w": n, "h": n},  // rectángulo de ESE lomo completo (de borde a borde y de la cabeza al pie), valores 0–1 desde la esquina superior izquierda de la imagen
      "categorias": string[],                    // 0 a 2 de la lista dada; [] si no estás seguro
      "confianza": "alta" | "media" | "baja"
    }
  ]
}

Reglas:
- Un elemento por lomo, en orden de izquierda a derecha (de arriba abajo si los libros están acostados).
- Lee solo lo que está impreso en cada lomo: no completes con lo que sepas del libro. Si un lomo no se puede leer, no lo incluyas.
- Cada caja cubre solo su lomo: las cajas de lomos vecinos no se superponen.`;

export function buildShelfPrompt(categories = []) {
  return SHELF_PROMPT + `\n\nCategorías existentes: ${categories.length ? categories.join(' | ') : '(ninguna)'}.`;
}

const limpio = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '') || null;

/** Respuesta de la IA → [{ titulo, autor, editorial, caja, categorias, confianza }] */
export function parseShelf(text) {
  const raw = extraerJson(text);
  const lista = Array.isArray(raw) ? raw : Array.isArray(raw?.libros) ? raw.libros : [];
  return lista.slice(0, 60).map((l) => ({
    titulo: limpio(l?.titulo, 300),
    autor: limpio(l?.autor, 300),
    editorial: limpio(l?.editorial, 200),
    isbn: isbnValido(l?.isbn) || null,
    caja: normalizeSpineBox(l?.caja),
    categorias: Array.isArray(l?.categorias) ? l.categorias.filter((c) => typeof c === 'string').slice(0, 3) : [],
    confianza: ['alta', 'media', 'baja'].includes(l?.confianza) ? l.confianza : 'media',
  })).filter((l) => l.titulo);
}
