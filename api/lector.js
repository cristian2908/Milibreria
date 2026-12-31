// Lectura de fotos SIN IA (gratis): el servicio «lector» (carpeta lector/, Python) lee el
// código de barras ISBN o el texto impreso, y aquí se completan los datos con el catálogo
// abierto (catalogo.js: Open Library y Google Books).
//
//   LECTOR_URL=http://lector:8088   (en .env; sin esta variable no se usa)
//
// Orden: contraportada (código de barras o ISBN impreso) → portada. Con ISBN, los datos
// salen del catálogo; sin ISBN, se devuelven el título y autor leídos y hasta 5 libros
// del catálogo que coinciden, para que el usuario elija. Si el título y el autor de uno de
// ellos están impresos en la portada, se usan esos (bien escritos, con tildes). Nada se inventa.

const { buscarIsbnGuardado, buscarPorTexto, buscarPorAutor, sinTildes } = require('./catalogo');

const TIMEOUT_MS = 30000;

function lectorUrl(env = process.env) {
  const u = String(env.LECTOR_URL || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[\w.-]+(:\d+)?$/.test(u) ? u : null;
}

/** Envía una foto ({ buf, mime, ext } de parseDataUrl) al lector. */
async function leerFoto(url, img, fetchImpl = fetch, ruta = 'leer') {
  const form = new FormData();
  form.append('foto', new Blob([img.buf], { type: img.mime }), `foto.${img.ext}`);
  const r = await fetchImpl(`${url}/${ruta}`, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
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
    if (cat?.encontrado && cat.titulo) {
      return {
        titulo: cat.subtitulo && cat.titulo ? `${cat.titulo}: ${cat.subtitulo}` : cat.titulo,
        autor: cat.autor || limpio(leido?.autor, 120), editorial: cat.editorial, isbn, paginas: cat.paginas,
        descripcion: null, categorias: [], confianza: cat.autor ? 'alta' : 'media', texto_visible: texto, // la descripción la completa la búsqueda por ISBN de la app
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
  const impresas = (leido.lineas || []).join(' ');
  let impreso = coincidirPortada(impresas, candidatos);
  if (!impreso && autor) {
    try { impreso = coincidirPortada(impresas, await buscarPorAutor(autor, { fetchImpl })); } catch (e) { console.error('lector autor:', e.message); }
  }
  return {
    titulo: impreso?.titulo || titulo, autor: impreso?.autor || autor,
    // sin ISBN aunque haya coincidencia: la misma obra tiene muchas ediciones, la elige el usuario
    isbn: null, categorias: [], confianza: impreso ? 'alta' : 'baja', texto_visible: texto,
    candidatos, _metodo: 'texto', _fuente: candidatos.length ? 'Open Library' : null,
  };
}

/**
 * ¿Alguno de los libros del catálogo está de verdad impreso en la portada? Deben aparecer el
 * título (sin subtítulo) y el apellido de un autor, sin contar tildes ni espacios (el OCR los
 * pierde). Entre varios gana el título más largo: «Cien años de soledad» y no «Cien años».
 */
function coincidirPortada(texto, candidatos) {
  const n = plano(texto);
  let mejor = null;
  for (const c of candidatos) {
    const titulo = String(c.titulo || '').split(':')[0].trim(), t = plano(titulo);
    if (t.length < 4 || !n.includes(t)) continue;
    // el apellido se busca fuera del título: «Stephen King», de otro autor King, no cuenta
    const resto = n.replace(t, ' ');
    const conAutor = String(c.autor || '').split(/,\s*/).some((a) => {
      const ap = plano(a.split(/\s+/).pop());
      return ap.length >= 4 && resto.includes(ap);
    });
    if (conAutor && (!mejor || t.length > mejor.largo)) mejor = { titulo, autor: c.autor, largo: t.length };
  }
  return mejor && { titulo: mejor.titulo, autor: mejor.autor };
}

// ── Foto del estante: varios lomos ──────────────────────────────────────
const plano = (s) => sinTildes(s).replace(/[^a-z0-9]/g, '');

/** «LOS DRAGONES DELEDEN» → «Los dragones deleden» (solo si viene casi todo en mayúsculas) */
function tipoOracion(t) {
  // el OCR escribe la Í de una palabra en mayúsculas como «i» minúscula: «PARTiCULA»
  t = t.replace(/\b([A-ZÑ]*)i([A-ZÑ]*)\b/g, (m, a, b) => ((a + b).length >= 2 ? `${a}Í${b}` : m));
  const letras = t.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (!letras || letras.replace(/[^A-ZÀ-Þ]/g, '').length < letras.length * 0.7) return t;
  const m = t.toLowerCase();
  return m.charAt(0).toUpperCase() + m.slice(1);
}

/**
 * Compara el texto de un lomo con los libros del catálogo. Solo se usa el título del
 * catálogo si de verdad está escrito en el lomo (sin tildes ni espacios, que el OCR pierde),
 * para no cambiar «Los dragones del Edén» por «The Dragons of Eden».
 */
function coincidir(texto, candidatos) {
  const n = plano(texto);
  const autores = (c) => String(c.autor || '').split(/,\s*/).filter(Boolean);
  const autorEn = (a) => { const p = plano(a); const ap = plano(a.split(/\s+/).pop()); return (p.length >= 4 && n.includes(p)) || (ap.length >= 4 && n.includes(ap)); };
  const tituloEn = (c) => { const t = plano(String(c.titulo || '').split(':')[0]); return t.length >= 4 && n.includes(t); };
  for (const c of candidatos) {
    const conAutor = autores(c).some(autorEn);
    if (tituloEn(c)) {
      return { titulo: String(c.titulo).split(':')[0].trim(), autor: conAutor ? c.autor : null, isbn: c.isbn || null, confianza: conAutor ? 'alta' : 'media' };
    }
  }
  // el autor sí aparece: se separa del título leído (en el lomo suele ir primero)
  for (const c of candidatos) {
    const nombres = autores(c).filter(autorEn);
    if (!nombres.length) continue;
    const palabras = texto.split(/\s+/);
    // corte: la palabra donde aparece por primera vez el apellido de cada autor (el OCR a veces pega palabras)
    let corte = 0, acumulado = '';
    const vistos = new Set();
    for (let i = 0; i < Math.min(palabras.length - 1, 7); i++) {
      acumulado += plano(palabras[i]);
      for (const a of nombres) {
        if (!vistos.has(a) && acumulado.includes(plano(a.split(/\s+/).pop()))) { vistos.add(a); corte = i + 1; }
      }
    }
    const resto = palabras.slice(corte).join(' ').replace(/^[YyEe&]\s+/, '');
    if (corte && resto) return { titulo: tipoOracion(resto), autor: nombres.join(', '), isbn: null, confianza: 'media' };
  }
  return { titulo: tipoOracion(texto), autor: null, isbn: null, confianza: 'baja' };
}

/** Ejecuta fn sobre la lista con a lo sumo n a la vez (amable con Open Library). */
async function enParalelo(lista, n, fn) {
  const out = new Array(lista.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, lista.length) }, async () => {
    while (i < lista.length) { const k = i++; out[k] = await fn(lista[k], k); }
  }));
  return out;
}

/**
 * Lee los lomos de una foto del estante con el lector local y busca cada uno en el catálogo.
 * Devuelve [{ titulo, autor, editorial, isbn, caja, categorias, confianza, texto }] (formato de la IA).
 */
async function leerLomosConLector(foto, { env = process.env, fetchImpl = fetch } = {}) {
  const url = lectorUrl(env);
  if (!url) return [];
  const r = await leerFoto(url, foto, fetchImpl, 'lomos');
  const lomos = (Array.isArray(r?.lomos) ? r.lomos : []).filter((l) => typeof l?.texto === 'string' && l.texto.trim()).slice(0, 60);
  return enParalelo(lomos, 4, async (l) => {
    const texto = l.texto.replace(/\s+/g, ' ').trim().slice(0, 200);
    let candidatos = [];
    try { candidatos = await buscarPorTexto(texto, null, { fetchImpl, libre: true }); } catch (e) { console.error('lomos catálogo:', e.message); }
    const m = coincidir(texto, candidatos);
    const c = l.caja || {};
    const num = (v) => (Number.isFinite(+v) ? Math.min(1, Math.max(0, +v)) : null);
    const caja = ['x', 'y', 'w', 'h'].every((k) => num(c[k]) !== null) ? { x: num(c.x), y: num(c.y), w: num(c.w), h: num(c.h) } : null;
    return { titulo: m.titulo, autor: m.autor, editorial: null, isbn: m.isbn, caja, categorias: [], confianza: m.confianza, texto };
  });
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

module.exports = { leerConLector, leerLomosConLector, lectorDisponible, lectorUrl, coincidir, coincidirPortada };
