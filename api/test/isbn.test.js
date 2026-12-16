// Búsqueda por ISBN con los catálogos simulados (no sale a internet ni necesita PostgreSQL).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const isbnRoutes = require('../isbn-routes');
const { buscarIsbn, aIsbn13 } = isbnRoutes;

// JPEG falso: firma correcta y tamaño suficiente
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 1)]);

function respuesta(status, body, tipo = 'json') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-length', String(tipo === 'json' ? 10 : body.length)]]),
    json: async () => body,
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length),
  };
}

function catalogo(rutas) {
  const pedidas = [];
  const f = async (url) => {
    pedidas.push(url);
    for (const [patron, r] of rutas) if (url.includes(patron)) return typeof r === 'function' ? r() : r;
    return respuesta(404, {});
  };
  f.pedidas = pedidas;
  return f;
}

const ISBN = '9788497592208';

test('ISBN-10 se convierte a ISBN-13', () => {
  assert.equal(aIsbn13('8497592204'), '9788497592208');
  assert.equal(aIsbn13(ISBN), ISBN);
});

test('Open Library completa páginas, datos y portada', async () => {
  const f = catalogo([
    ['api/books', respuesta(200, { [`ISBN:${ISBN}`]: {
      title: 'Cien años de soledad', authors: [{ name: 'Gabriel García Márquez' }],
      number_of_pages: 471, publishers: [{ name: 'Debolsillo' }],
      cover: { large: 'https://covers.openlibrary.org/b/id/1-L.jpg' },
    } })],
    ['/isbn/', respuesta(200, { description: { value: 'Una saga familiar.' } })],
    ['covers.openlibrary.org', respuesta(200, JPEG, 'img')],
  ]);
  const r = await buscarIsbn(ISBN, { fetchImpl: f });
  assert.equal(r.encontrado, true);
  assert.equal(r.titulo, 'Cien años de soledad');
  assert.equal(r.autor, 'Gabriel García Márquez');
  assert.equal(r.paginas, 471);
  assert.equal(r.editorial, 'Debolsillo');
  assert.equal(r.descripcion, 'Una saga familiar.');
  assert.match(r.portada, /^data:image\/jpeg;base64,/);
  assert.equal(r.fuente, 'Open Library');
  assert.ok(!f.pedidas.some((u) => u.includes('googleapis')), 'no consulta Google si no falta nada');
});

test('Si faltan páginas, Google Books las completa', async () => {
  const f = catalogo([
    ['api/books', respuesta(200, { [`ISBN:${ISBN}`]: { title: 'Libro', cover: { large: 'https://covers.openlibrary.org/b/id/1-L.jpg' } } })],
    ['/isbn/', respuesta(200, { pagination: 'xii, 320 p.' })],
    ['googleapis', respuesta(200, { items: [{ volumeInfo: { title: 'Libro', pageCount: 999, authors: ['A', 'B'] } }] })],
    ['covers.openlibrary.org', respuesta(200, JPEG, 'img')],
  ]);
  const r = await buscarIsbn(ISBN, { fetchImpl: f });
  assert.equal(r.paginas, 320, 'la paginación de Open Library gana');
  assert.equal(r.autor, 'A, B');
  assert.equal(r.fuente, 'Open Library + Google Books');
});

test('Portada vacía, no imagen o de otro dominio se descarta', async () => {
  const f = catalogo([
    ['api/books', respuesta(200, { [`ISBN:${ISBN}`]: { title: 'X', number_of_pages: 100, cover: { large: 'https://malo.example/x.jpg' } } })],
    ['/isbn/', respuesta(200, {})],
    ['googleapis', respuesta(200, { items: [{ volumeInfo: { imageLinks: { thumbnail: 'http://books.google.com/books/content?id=1' } } }] })],
    ['books.google.com', respuesta(200, Buffer.from('<html>no</html>'.repeat(300)), 'img')],
  ]);
  const r = await buscarIsbn(ISBN, { fetchImpl: f });
  assert.equal(r.portada, null);
  assert.ok(!f.pedidas.some((u) => u.includes('malo.example')));
});

test('No encontrado vs. catálogo caído', async () => {
  const vacio = catalogo([['api/books', respuesta(200, {})], ['googleapis', respuesta(200, { totalItems: 0 })]]);
  assert.deepEqual(await buscarIsbn(ISBN, { fetchImpl: vacio }), { encontrado: false, error: false });
  const caido = catalogo([['api/books', respuesta(503, {})], ['googleapis', respuesta(429, {})]]);
  assert.deepEqual(await buscarIsbn(ISBN, { fetchImpl: caido }), { encontrado: false, error: true });
});

test('Ruta GET /api/isbn/:isbn: pide sesión, valida y responde', async (t) => {
  const app = express();
  const auth = (req, res, next) => (req.get('Authorization') ? ((req.user = { id: 1 }), next()) : res.status(401).end());
  const f = catalogo([
    ['api/books', respuesta(200, { [`ISBN:${ISBN}`]: { title: 'Libro', number_of_pages: 200, cover: { large: 'https://covers.openlibrary.org/b/id/1-L.jpg' } } })],
    ['covers.openlibrary.org', respuesta(200, JPEG, 'img')],
  ]);
  isbnRoutes(app, { auth, fetchImpl: f });
  const srv = app.listen(0);
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}/api/isbn`;
  const H = { headers: { Authorization: 'Bearer x' } };

  assert.equal((await fetch(`${base}/${ISBN}`)).status, 401);
  assert.equal((await fetch(`${base}/9788497592209`, H)).status, 400, 'dígito de control malo');
  const r = await fetch(`${base}/978-84-9759-220-8`, H);
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.paginas, 200);
  assert.equal(d.encontrado, undefined);
  const antes = f.pedidas.length;
  await fetch(`${base}/${ISBN}`, H);
  assert.equal(f.pedidas.length, antes, 'la segunda vez sale de la caché');
});
