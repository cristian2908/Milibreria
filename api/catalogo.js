// Catálogos abiertos de libros: Open Library (gratis, sin clave) y Google Books de respaldo.
// Lo usan la búsqueda por ISBN (isbn-routes.js) y el lector local de fotos (lector.js),
// así la consulta y su caché están en un solo lugar. Sin dependencias: fetch de Node 20+.

const TIMEOUT_MS = 8000;
const MAX_PORTADA = 4 * 1024 * 1024;
const MIN_PORTADA = 2000; // menos que esto es un marcador vacío, no una portada
const CACHE_MS = 24 * 60 * 60 * 1000;
const UA = 'MiBiblioteca/2.0 (catalogo personal)';

/** ISBN-10 → ISBN-13 (los catálogos indexan mejor el 13) */
function aIsbn13(isbn) {
  if (isbn.length === 13) return isbn;
  const base = `978${isbn.slice(0, 9)}`;
  const sum = [...base].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
  return base + ((10 - (sum % 10)) % 10);
}

const txt = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null);
const pags = (v) => {
  const n = typeof v === 'number' ? v : parseInt(String(v || '').replace(/[^\d]/g, ' ').trim().split(/\s+/).map(Number).sort((a, b) => b - a)[0], 10);
  return Number.isFinite(n) && n >= 10 && n <= 5000 ? Math.round(n) : null;
};
/** Solo https a los dominios de los catálogos (nada de redirigir la API a otros sitios) */
const urlPortadaOk = (u) => {
  try {
    const url = new URL(String(u).replace(/^http:\/\//, 'https://'));
    return url.protocol === 'https:' && /(^|\.)(openlibrary\.org|archive\.org|books\.google\.com|googleusercontent\.com|googleapis\.com)$/.test(url.hostname) ? url.toString() : null;
  } catch { return null; }
};

async function pedirJson(url, fetchImpl) {
  const r = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) { const e = new Error(`${new URL(url).hostname} ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

async function buscarOpenLibrary(isbn, fetchImpl) {
  const data = await pedirJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`, fetchImpl);
  const d = data?.[`ISBN:${isbn}`];
  if (!d) return null;
  let paginas = pags(d.number_of_pages) || pags(d.pagination);
  let descripcion = null;
  // la edición a veces tiene páginas y resumen que jscmd=data no trae
  if (!paginas || !d.excerpts) {
    try {
      const ed = await pedirJson(`https://openlibrary.org/isbn/${isbn}.json`, fetchImpl);
      paginas = paginas || pags(ed?.number_of_pages) || pags(ed?.pagination);
      const desc = ed?.description;
      descripcion = txt(typeof desc === 'string' ? desc : desc?.value, 2000);
    } catch { /* opcional */ }
  }
  return {
    titulo: txt(d.title, 200),
    subtitulo: txt(d.subtitle, 200),
    autor: txt((d.authors || []).map((a) => a?.name).filter(Boolean).join(', '), 200),
    editorial: txt(d.publishers?.[0]?.name, 120),
    paginas,
    descripcion,
    portadaUrl: urlPortadaOk(d.cover?.large || d.cover?.medium || `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`),
    fuente: 'Open Library',
  };
}

async function buscarGoogle(isbn, fetchImpl, clave) {
  const k = clave ? `&key=${encodeURIComponent(clave)}` : '';
  const data = await pedirJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&maxResults=1${k}`, fetchImpl);
  const v = data?.items?.[0]?.volumeInfo;
  if (!v) return null;
  const img = v.imageLinks?.extraLarge || v.imageLinks?.large || v.imageLinks?.medium || v.imageLinks?.thumbnail;
  return {
    titulo: txt(v.title, 200),
    subtitulo: txt(v.subtitle, 200),
    autor: txt((v.authors || []).join(', '), 200),
    editorial: txt(v.publisher, 120),
    paginas: pags(v.pageCount),
    descripcion: txt(String(v.description || '').replace(/<[^>]+>/g, ' '), 2000),
    portadaUrl: img ? urlPortadaOk(img.replace(/&edge=curl/, '')) : null,
    fuente: 'Google Books',
  };
}

// Firma real del archivo (mismo criterio que /api/portadas)
function tipoImagen(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

async function bajarPortada(url, fetchImpl) {
  if (!url) return null;
  try {
    const r = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return null;
    if (Number(r.headers.get('content-length')) > MAX_PORTADA) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < MIN_PORTADA || buf.length > MAX_PORTADA) return null;
    const mime = tipoImagen(buf);
    return mime ? `data:${mime};base64,${buf.toString('base64')}` : null;
  } catch { return null; }
}

/** Busca en los catálogos y junta lo encontrado (Open Library primero). */
async function buscarIsbn(isbnEntrada, { fetchImpl = fetch, claveGoogle = process.env.GOOGLE_BOOKS_API_KEY } = {}) {
  const isbn = aIsbn13(isbnEntrada);
  const fuentes = [];
  let errores = 0;
  try { const r = await buscarOpenLibrary(isbn, fetchImpl); if (r) fuentes.push(r); } catch (e) { errores++; console.error('isbn openlibrary:', e.message); }
  const falta = (o) => !o || !o.paginas || !o.titulo || !o.autor || !o.portadaUrl;
  if (falta(fuentes[0])) {
    try { const r = await buscarGoogle(isbn, fetchImpl, claveGoogle); if (r) fuentes.push(r); } catch (e) { errores++; console.error('isbn google:', e.message); }
  }
  if (!fuentes.length) return { encontrado: false, error: errores === 2 };

  const campo = (k) => fuentes.map((f) => f[k]).find((v) => v) || null;
  let portada = null;
  for (const f of fuentes) { portada = await bajarPortada(f.portadaUrl, fetchImpl); if (portada) break; }
  return {
    encontrado: true,
    isbn,
    titulo: campo('titulo'),
    subtitulo: campo('subtitulo'),
    autor: campo('autor'),
    editorial: campo('editorial'),
    paginas: campo('paginas'),
    descripcion: campo('descripcion'),
    portada,
    fuente: [...new Set(fuentes.map((f) => f.fuente))].join(' + '),
  };
}


// ── Caché compartida (ISBN y búsquedas por texto) ──────────────────────
const cache = new Map();
function enCache(clave, fn) {
  const g = cache.get(clave);
  if (g && Date.now() - g.t < CACHE_MS) return Promise.resolve(g.v);
  return fn().then((v) => {
    cache.set(clave, { t: Date.now(), v });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return v;
  });
}

/** buscarIsbn con caché: lo que no se encontró también se recuerda (un error de red no). */
function buscarIsbnGuardado(isbn, opciones = {}) {
  const clave = `isbn:${aIsbn13(isbn)}`;
  const g = cache.get(clave);
  if (g && Date.now() - g.t < CACHE_MS) return Promise.resolve(g.v);
  return buscarIsbn(isbn, opciones).then((r) => {
    if (r.encontrado || !r.error) {
      cache.set(clave, { t: Date.now(), v: r });
      if (cache.size > 500) cache.delete(cache.keys().next().value);
    }
    return r;
  });
}

const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// Prefijos ISBN de editoriales en español (España, México, Colombia, Argentina, Chile, Perú...)
const ISBN_ES = /^978(84|607|958|950|956|987|612|980|9942|9945|9962|9968|9972|9974|9978|99905|99922|99939)/;

/**
 * Libros que coinciden con un texto leído en la portada (título y autor probables).
 * El texto puede venir sin tildes ni espacios bien puestos (OCR): Open Library lo tolera.
 * Devuelve hasta 5: { titulo, autor, anio, isbn, portadaUrl } — el usuario elige.
 */
async function buscarPorTexto(titulo, autor, { fetchImpl = fetch, libre = false } = {}) {
  const t = txt(titulo, 160);
  if (!t) return [];
  const a = txt(autor, 80);
  const clave = `texto:${libre ? 'libre:' : ''}${sinTildes(t)}|${sinTildes(a)}`;
  return enCache(clave, async () => {
    const pedir = async (params) => {
      const q = new URLSearchParams({ ...params, limit: '5', fields: 'title,subtitle,author_name,first_publish_year,isbn,cover_i' });
      const data = await pedirJson(`https://openlibrary.org/search.json?${q}`, fetchImpl);
      return Array.isArray(data?.docs) ? data.docs : [];
    };
    let docs = libre ? [] : await pedir(a ? { title: t, author: a } : { title: t });
    if (!docs.length) docs = await pedir({ q: [t, a].filter(Boolean).join(' ') }); // título y autor mal separados
    return docs.slice(0, 5).map((d) => {
      const isbns = (Array.isArray(d.isbn) ? d.isbn : []).filter((i) => /^97[89]\d{10}$/.test(i));
      return {
        titulo: txt(d.subtitle && d.title ? `${d.title}: ${d.subtitle}` : d.title, 200),
        autor: txt((d.author_name || []).slice(0, 3).join(', '), 200),
        anio: Number.isInteger(d.first_publish_year) ? d.first_publish_year : null,
        // una edición en español si la hay (la misma obra tiene muchas ediciones)
        isbn: isbns.find((i) => ISBN_ES.test(i)) || isbns[0] || null,
        portadaUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${Number(d.cover_i)}-M.jpg` : null,
      };
    }).filter((c) => c.titulo);
  });
}

/**
 * Obras de un autor, con el título de su edición en español si la hay. Sirve cuando el OCR
 * pegó las palabras del título («ELCOMETA HALLEY») y buscarlo no da nada: el nombre del autor
 * se lee mejor, y el título se compara después sin espacios (lector.js, coincidirPortada).
 */
async function buscarPorAutor(autor, { fetchImpl = fetch } = {}) {
  const a = (txt(autor, 80) || '').replace(/["\\:]/g, ' ').trim();
  if (a.split(/\s+/).length < 2) return [];
  return enCache(`autor:${sinTildes(a)}`, async () => {
    const q = new URLSearchParams({ q: `author:"${a}" language:spa`, lang: 'es', limit: '100', fields: 'title,author_name,first_publish_year,cover_i,editions,editions.title,editions.language' });
    const data = await pedirJson(`https://openlibrary.org/search.json?${q}`, fetchImpl);
    return (Array.isArray(data?.docs) ? data.docs : []).flatMap((d) => {
      const titulos = [...(d.editions?.docs || []).map((e) => e?.title), d.title].map((t) => txt(t, 200)).filter(Boolean);
      return [...new Set(titulos)].map((titulo) => ({
        titulo, autor: txt((d.author_name || []).slice(0, 3).join(', '), 200),
        anio: Number.isInteger(d.first_publish_year) ? d.first_publish_year : null, isbn: null,
        portadaUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${Number(d.cover_i)}-M.jpg` : null,
      }));
    });
  });
}

module.exports = { buscarPorAutor, buscarIsbn, buscarIsbnGuardado, buscarPorTexto, aIsbn13, sinTildes, CACHE_MS, _cache: cache };
