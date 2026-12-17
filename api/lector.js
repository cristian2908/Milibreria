// Lectura de fotos SIN IA (gratis): el servicio «lector» (carpeta lector/, Python) lee el
// código de barras ISBN o el texto impreso, y aquí se completan los datos con el catálogo
// abierto (catalogo.js: Open Library y Google Books).
//
//   LECTOR_URL=http://lector:8088   (en .env; sin esta variable no se usa)
//
// Orden: contraportada (código de barras o ISBN impreso) → portada. Con ISBN, los datos
// salen del catálogo; sin ISBN, se devuelven el título y autor leídos y hasta 5 libros
// del catálogo que coinciden, para que el usuario elija. Nada se inventa.

const { buscarIsbnGuardado, buscarPorTexto } = require('./catalogo');

const TIMEOUT_MS = 30000;

function lectorUrl(env = process.env) {
  const u = String(env.LECTOR_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[\w.-]+(:\d+)?$/.test(u) ? u : null;
}

/** Envía una foto ({ buf, mime, ext } de parseDataUrl) al lector. */
async function leerFoto(url, img, fetchImpl = fetch) {
  const form = new FormData();
  form.append('foto', new Blob([img.buf], { type: img.mime }), `foto.${img.ext}`);
  const r = await fetchImpl(`${url}/leer`, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`lector ${r.status}`);
  return r.json();
}

const limpio = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null);

/**
 * Lee portada y contraportada con el lector local. Devuelve el objeto de lectura que
 * espera la app (mismos campos que la lectura con IA) o null si no se leyó nada útil.
 */
async function leerConLector({ front, back }, { env = process.env, fetchImpl = fetch } = {}) {
  const url = lectorUrl(env);
  if (!url) return null;

  let isbn = null, metodo = null, leido = null;
  const lineas = [];
  for (const img of [back, front].filter(Boolean)) {
    const r = await leerFoto(url, img, fetchImpl);
    if (Array.isArray(r?.leido?.lineas)) lineas.push(...r.leido.lineas.filter((l) => typeof l === 'string'));
    if (!isbn && typeof r?.isbn === 'string' && /^97[89]\d{10}$/.test(r.isbn)) { isbn = r.isbn; metodo = r.metodo; }
    if (img === front && r?.leido) leido = r.leido;
    // con ISBN de la contraportada igual se lee la portada: si el catálogo no tiene ese
    // ISBN, al menos quedan el título y el autor impresos
  }
  const texto = lineas.join('\n').slice(0, 4000);

  if (isbn) {
    let cat = null;
    try { cat = await buscarIsbnGuardado(isbn, { fetchImpl }); } catch (e) { console.error('lector catálogo:', e.message); }
    if (cat?.encontrado) {
      return {
        titulo: cat.subtitulo && cat.titulo ? `${cat.titulo}: ${cat.subtitulo}` : cat.titulo,
        autor: cat.autor, editorial: cat.editorial, isbn, paginas: cat.paginas,
        descripcion: null, categorias: [], confianza: 'alta', texto_visible: texto, // la descripción la completa la búsqueda por ISBN de la app
        _metodo: metodo, _fuente: cat.fuente,
      };
    }
    // ISBN cierto pero sin datos en el catálogo: título y autor leídos, para revisar
    return {
      titulo: limpio(leido?.titulo, 200), autor: limpio(leido?.autor, 200), isbn,
      categorias: [], confianza: 'baja', texto_visible: texto, _metodo: metodo, _fuente: null,
    };
  }

  const titulo = limpio(leido?.titulo, 200), autor = limpio(leido?.autor, 120);
  if (!titulo) return null;
  let candidatos = [];
  try { candidatos = await buscarPorTexto(titulo, autor, { fetchImpl }); } catch (e) { console.error('lector búsqueda:', e.message); }
  return {
    titulo, autor, isbn: null, categorias: [], confianza: 'baja', texto_visible: texto,
    candidatos, _metodo: 'texto', _fuente: candidatos.length ? 'Open Library' : null,
  };
}

/** ¿Responde el lector? (para la ruta de estado) */
async function lectorDisponible(env = process.env, fetchImpl = fetch) {
  const url = lectorUrl(env);
  if (!url) return false;
  try {
    const r = await fetchImpl(`${url}/salud`, { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch { return false; }
}

module.exports = { leerConLector, lectorDisponible, lectorUrl };
