// POST /api/libros/analizar: cómo se reparten el lector local y la IA (todo simulado, sin red ni PostgreSQL).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

process.env.OPENROUTER_API_KEY = 'clave-de-prueba';
process.env.OPENROUTER_MODELS = 'uno:free,dos:free';
process.env.IA_PROVEEDOR = 'openrouter';
process.env.LECTOR_URL = 'http://lector:8088';
const estanteria = require('../estanteria-routes');
const catalogo = require('../catalogo');

const FOTO = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')}`;
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const ia = (datos) => json(200, { choices: [{ message: { content: JSON.stringify(datos) }, finish_reason: 'stop' }] });
const portada = (titulo, autor, lineas = [autor, titulo]) => ({ metodo: 'texto', isbn: null, leido: { titulo, autor, lineas } });

async function analizar(t, { lector, docs = [], modelos = {} }) {
  catalogo._cache.clear();
  const real = global.fetch, pedidos = [];
  t.mock.method(console, 'error', () => {});
  t.mock.method(global, 'fetch', async (url, opts) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return real(url, opts);
    if (u.startsWith('http://lector')) return json(200, lector);
    if (u.includes('openrouter.ai')) { const m = JSON.parse(opts.body).model; pedidos.push(m); return modelos[m](); }
    if (u.includes('search.json')) return json(200, { docs });
    return json(404, {});
  });
  const app = express();
  estanteria(app, null, { auth: (req, _res, next) => { req.user = { id: 1, rol: 'editor' }; next(); } });
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  t.after(() => srv.close());
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/libros/analizar`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ portada: FOTO }),
  });
  return { status: r.status, datos: await r.json(), pedidos };
}

test('título y autor impresos que están en el catálogo: se usan los del catálogo, sin gastar IA', async (t) => {
  const { datos, pedidos } = await analizar(t, {
    lector: portada('Cien anos de soledad', 'Gabriel Garcia Marquez'),
    docs: [
      { title: 'Cien años', author_name: ['Otra Márquez'] },
      { title: 'Cien años de soledad', author_name: ['Gabriel García Márquez'], isbn: ['9788497592208'] },
    ],
  });
  assert.deepEqual([datos.titulo, datos.autor, datos.isbn], ['Cien años de soledad', 'Gabriel García Márquez', null]);
  assert.equal(datos.candidatos.length, 2);
  assert.equal(pedidos.length, 0);
});

test('candidatos que no coinciden con la portada: decide la IA', async (t) => {
  const { datos } = await analizar(t, {
    lector: portada('ELHOMBRE QUE CONFUNDIO', 'ASUN MUJER'),
    docs: [{ title: 'El hombre', author_name: ['Otro Autor'] }],
    modelos: { 'uno:free': () => ia({ titulo: 'El hombre que confundió a su mujer con un sombrero', autor: ['Oliver Sacks'], texto_visible: '' }) },
  });
  assert.deepEqual([datos.titulo, datos.autor, datos._proveedor], ['El hombre que confundió a su mujer con un sombrero', 'Oliver Sacks', 'openrouter']);
});

test('modelo gratuito saturado (429 del proveedor): se prueba el siguiente', async (t) => {
  const { datos, pedidos } = await analizar(t, {
    lector: portada(null, null, []),
    modelos: { 'uno:free': () => json(429, { error: {} }), 'dos:free': () => ia({ titulo: 1984, autor: 'George Orwell' }) },
  });
  assert.deepEqual(pedidos, ['uno:free', 'dos:free']);
  assert.deepEqual([datos.titulo, datos.autor], ['1984', 'George Orwell']);
});

test('límite de la cuenta: no se insiste y se devuelve lo que leyó el lector, con aviso', async (t) => {
  const { status, datos, pedidos } = await analizar(t, {
    lector: portada('El resplandor', 'STEPHEN KING'),
    modelos: { 'uno:free': () => json(429, { error: {} }, { 'X-RateLimit-Limit': '50' }) },
  });
  assert.equal(status, 200);
  assert.deepEqual(pedidos, ['uno:free']);
  assert.deepEqual([datos.titulo, datos.autor, datos._ia], ['El resplandor', 'STEPHEN KING', 'rate_limited']);
});

test('ni el lector ni la IA leyeron nada: error claro, no un formulario vacío', async (t) => {
  const vacia = () => ia({ titulo: null, autor: 'desconocido' });
  const { status, datos } = await analizar(t, { lector: portada(null, null, []), modelos: { 'uno:free': vacia, 'dos:free': vacia } });
  assert.equal(status, 502);
  assert.equal(datos.codigo, 'fallo');
});
