// Lector local de fotos + catálogo, con el lector y los catálogos simulados (sin red ni PostgreSQL).
const test = require('node:test');
const assert = require('node:assert/strict');
const { leerConLector, lectorUrl } = require('../lector');
const catalogo = require('../catalogo');

const JPEG = { buf: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mime: 'image/jpeg', ext: 'jpg' };
const ENV = { LECTOR_URL: 'http://lector:8088' };
const json = (status, body) => ({ ok: status < 300, status, headers: new Map(), json: async () => body });

/** fetch simulado: el lector responde según la foto (contraportada primero) y el catálogo según la URL */
function simulado({ lector = [], ol = {} } = {}) {
  const pedidas = [];
  let i = 0;
  const f = async (url, opts) => {
    pedidas.push(String(url));
    if (/^http:\/\/lector:8088\/(leer|lomos)$/.test(String(url))) {
      assert.ok(opts.body instanceof FormData, 'la foto va como multipart');
      return json(200, lector[i++] || { metodo: 'texto', isbn: null, leido: { titulo: null, autor: null, lineas: [] } });
    }
    for (const [patron, r] of Object.entries(ol)) if (String(url).includes(patron)) return typeof r === 'function' ? r(url) : r;
    return json(404, {});
  };
  f.pedidas = pedidas;
  return f;
}

test.beforeEach(() => catalogo._cache.clear());

test('LECTOR_URL: solo una URL http(s) simple', () => {
  assert.equal(lectorUrl({ LECTOR_URL: 'http://lector:8088/' }), 'http://lector:8088');
  assert.equal(lectorUrl({ LECTOR_URL: '' }), null);
  assert.equal(lectorUrl({ LECTOR_URL: 'file:///etc/passwd' }), null);
  assert.equal(lectorUrl({ LECTOR_URL: 'http://a:1/x?y' }), null);
});

test('código de barras en la contraportada → datos del catálogo', async () => {
  const f = simulado({
    lector: [
      { metodo: 'isbn', isbn: '9789584258434', leido: null },
      { metodo: 'texto', isbn: null, leido: { titulo: 'STEPHEN HAWKING', autor: 'AGUJEROSNEGROS', lineas: ['STEPHEN', 'HAWKING'] } },
    ],
    ol: {
      'api/books': json(200, { 'ISBN:9789584258434': { title: 'Agujeros negros', authors: [{ name: 'Stephen Hawking' }], number_of_pages: 96, publishers: [{ name: 'Crítica' }] } }),
      '/isbn/': json(200, {}),
    },
  });
  const r = await leerConLector({ front: JPEG, back: JPEG }, { env: ENV, fetchImpl: f });
  assert.equal(r.isbn, '9789584258434');
  assert.equal(r.titulo, 'Agujeros negros');           // del catálogo, con tildes y bien escrito
  assert.equal(r.autor, 'Stephen Hawking');
  assert.equal(r.paginas, 96);
  assert.equal(r.editorial, 'Crítica');
  assert.equal(r.confianza, 'alta');
  assert.equal(r.descripcion, null);                    // la descripción no se inventa ni se trae aquí
  assert.equal(f.pedidas.filter((u) => u.includes('lector')).length, 2);
});

test('ISBN impreso sin datos en el catálogo → ISBN y texto leído, con poca confianza', async () => {
  const f = simulado({
    lector: [
      { metodo: 'isbn_texto', isbn: '9786077474968', leido: { titulo: 'x', autor: null, lineas: ['ISBN 978-607-747-496-8'] } },
      { metodo: 'texto', isbn: null, leido: { titulo: 'NEUROCIENCIA', autor: 'FUSTER', lineas: ['NEUROCIENCIA', 'FUSTER'] } },
    ],
    ol: { 'api/books': json(200, {}), 'googleapis.com': json(200, { totalItems: 0 }) },
  });
  const r = await leerConLector({ front: JPEG, back: JPEG }, { env: ENV, fetchImpl: f });
  assert.equal(r.isbn, '9786077474968');
  assert.equal(r.titulo, 'NEUROCIENCIA');
  assert.equal(r.confianza, 'baja');
  assert.match(r.texto_visible, /ISBN 978-607/);
});

test('sin ISBN → título leído y libros del catálogo para elegir', async () => {
  const f = simulado({
    lector: [{ metodo: 'texto', isbn: null, leido: { titulo: 'ELCOMETA HALLEY', autor: 'ISAACASIMOV', lineas: [] } }],
    ol: {
      'search.json': (url) => (url.includes('author=') ? json(200, { docs: [] }) : json(200, { docs: [
        { title: 'El cometa Halley', author_name: ['Isaac Asimov'], first_publish_year: 1985, isbn: ['0802767052', '9780802767059', '9788401370342'], cover_i: 12 },
        { title: 'Asimov\'s guide to Halley\'s comet', author_name: ['Isaac Asimov'], isbn: ['9780802767066'] },
      ] })),
    },
  });
  const r = await leerConLector({ front: JPEG }, { env: ENV, fetchImpl: f });
  assert.equal(r.isbn, null);
  assert.equal(r.candidatos.length, 2);
  assert.deepEqual(r.candidatos[0], { titulo: 'El cometa Halley', autor: 'Isaac Asimov', anio: 1985, isbn: '9788401370342', portadaUrl: 'https://covers.openlibrary.org/b/id/12-M.jpg' });
  // primero título + autor; sin resultados, búsqueda libre (el OCR pega palabras)
  const busquedas = f.pedidas.filter((u) => u.includes('search.json'));
  assert.equal(busquedas.length, 2);
  assert.match(busquedas[1], /[?&]q=ELCOMETA\+HALLEY\+ISAACASIMOV/);
});

test('nada legible → null (la API prueba con IA si la hay)', async () => {
  const f = simulado({ lector: [{ metodo: 'texto', isbn: null, leido: { titulo: null, autor: null, lineas: [] } }] });
  assert.equal(await leerConLector({ front: JPEG }, { env: ENV, fetchImpl: f }), null);
});

test('sin LECTOR_URL no se llama a nada', async () => {
  const f = simulado();
  assert.equal(await leerConLector({ front: JPEG }, { env: {}, fetchImpl: f }), null);
  assert.equal(f.pedidas.length, 0);
});

test('lomos: un libro por lomo; el título del catálogo solo si está escrito en el lomo', async () => {
  const { leerLomosConLector } = require('../lector');
  const caja = (x) => ({ x, y: 0.27, w: 0.08, h: 0.46 });
  const f = simulado({
    lector: [{ lomos: [
      { texto: 'CARL SAGAN LOS DRAGONES DELEDEN', caja: caja(0.05), confianza: 0.9 },
      { texto: 'STEPHEN HAWKING HISTORIADEL TIEMPO', caja: caja(0.77), confianza: 0.9 },
      { texto: 'JOHND.BARROW ELLIBRODELANADA', caja: caja(0.25), confianza: 0.9 },
    ] }],
    ol: {
      'search.json': (url) => {
        const q = decodeURIComponent(url).replace(/\+/g, ' ');
        if (q.includes('SAGAN')) return json(200, { docs: [{ title: 'The Dragons of Eden', author_name: ['Carl Sagan'], isbn: ['9780345346292'] }] });
        if (q.includes('HAWKING')) return json(200, { docs: [{ title: 'Historia del tiempo', subtitle: 'del big bang a los agujeros negros', author_name: ['Stephen Hawking'], isbn: ['9780553380163', '9788484328629'] }] });
        return json(200, { docs: [] });
      },
    },
  });
  const libros = await leerLomosConLector(JPEG, { env: ENV, fetchImpl: f });
  assert.equal(libros.length, 3);
  // el catálogo en inglés no reemplaza el título en español: solo aporta el autor
  assert.deepEqual([libros[0].titulo, libros[0].autor, libros[0].confianza], ['Los dragones deleden', 'Carl Sagan', 'media']);
  // título y autor del catálogo, con tildes y espacios, y la edición en español
  assert.deepEqual([libros[1].titulo, libros[1].autor, libros[1].isbn, libros[1].confianza], ['Historia del tiempo', 'Stephen Hawking', '9788484328629', 'alta']);
  // sin coincidencias: el texto leído, para revisar
  assert.deepEqual([libros[2].titulo, libros[2].autor, libros[2].confianza], ['Johnd.barrow ellibrodelanada', null, 'baja']);
  assert.deepEqual(libros[2].caja, caja(0.25));
  assert.ok(f.pedidas[0].endsWith('/lomos'));
  // búsqueda libre directa (sin el intento por título y autor separados)
  assert.equal(f.pedidas.filter((u) => u.includes('search.json')).length, 3);
  assert.ok(f.pedidas.filter((u) => u.includes('search.json')).every((u) => u.includes('q=')));
});

test('el OCR pegó el título: se busca por autor y se usa el título del catálogo', async () => {
  const f = simulado({
    lector: [{ metodo: 'texto', isbn: null, leido: { titulo: 'ELCOMETA HALLEY', autor: 'ISAAC ASIMOV', lineas: ['ELCOMETA', 'HALLEY', 'ISAACASIMOV'] } }],
    ol: {
      'search.json': (url) => (new URL(url).searchParams.get('q')?.startsWith('author:') ? json(200, { docs: [
        { title: 'Foundation', author_name: ['Isaac Asimov'], editions: { docs: [{ title: 'Fundación' }] } },
        { title: "Asimov's guide to Halley's comet", author_name: ['Isaac Asimov'], editions: { docs: [{ title: 'El cometa Halley' }] } },
      ] }) : json(200, { docs: [] })),
    },
  });
  const r = await leerConLector({ front: JPEG }, { env: ENV, fetchImpl: f });
  assert.deepEqual([r.titulo, r.autor, r.confianza], ['El cometa Halley', 'Isaac Asimov', 'alta']);
});
