// Buscar un libro por ISBN en catálogos abiertos para completar páginas, portada y demás datos.
//
//   GET /api/isbn/:isbn   → { isbn, titulo, subtitulo, autor, editorial, paginas, descripcion,
//                             portada (data URL JPEG/PNG o null), fuente }
//
// 1) Open Library (openlibrary.org, gratis y sin clave).
// 2) Google Books para lo que falte. Sin clave funciona con un límite por IP; con
//    GOOGLE_BOOKS_API_KEY=... en .env el límite es mucho mayor (opcional).
//
// La portada se baja aquí y va al navegador como data URL: así se guarda en /portadas
// igual que una foto propia (y la estantería puede leer sus colores sin problemas de CORS).
// Sin dependencias nuevas: usa fetch de Node 20.

const { isbnValido, limitador } = require('./estanteria-routes');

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

module.exports = Object.assign(function isbnRoutes(app, { auth, fetchImpl } = {}) {
  if (!auth) throw new Error('isbn-routes: falta el middleware auth');
  const limite = limitador(30, 60 * 1000); // 30 búsquedas por minuto y usuario
  const cache = new Map();

  app.get('/api/isbn/:isbn', auth, limite, async (req, res) => {
    const isbn = isbnValido(req.params.isbn);
    if (!isbn) return res.status(400).json({ error: 'ISBN inválido (revisa los dígitos)', codigo: 'invalido' });
    const clave = aIsbn13(isbn);
    const guardado = cache.get(clave);
    if (guardado && Date.now() - guardado.t < CACHE_MS) return res.json(guardado.r);
    try {
      const r = await buscarIsbn(isbn, { fetchImpl: fetchImpl || fetch });
      if (!r.encontrado) {
        return r.error
          ? res.status(502).json({ error: 'No se pudo consultar el catálogo; intenta más tarde', codigo: 'fallo' })
          : res.status(404).json({ error: 'No se encontró ese ISBN en el catálogo', codigo: 'no_encontrado' });
      }
      const { encontrado, ...datos } = r;
      cache.set(clave, { t: Date.now(), r: datos });
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      res.json(datos);
    } catch (e) {
      console.error('isbn:', e.message);
      res.status(502).json({ error: 'No se pudo consultar el catálogo; intenta más tarde', codigo: 'fallo' });
    }
  });
}, { buscarIsbn, aIsbn13 });
