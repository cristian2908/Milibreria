// Pruebas de la API con un PostgreSQL de verdad.
//   TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres npm test
// Crea bases temporales (mb_test_*) y las borra al terminar. Sin esa variable, se saltan.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const ADMIN_URL = process.env.TEST_PG_ADMIN_URL;
const SECRETO = 'x'.repeat(48);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-test-'));
process.env.PORTADAS_DIR = path.join(TMP, 'portadas');

const { leerConfig } = require('../config');
const { crearTablasBase, migrar } = require('../db');
const { crearApp } = require('../server');
const { repoUsuarios } = require('../auth');

// frontend falso con un script en línea, para probar la CSP
const FRONT = path.join(TMP, 'front');
fs.mkdirSync(FRONT, { recursive: true });
fs.writeFileSync(path.join(FRONT, 'index.html'), '<!doctype html><script>var a=1;</script><div id="root"></div>');

async function baseTemporal() {
  const admin = new Pool({ connectionString: ADMIN_URL });
  const nombre = `mb_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await admin.query(`CREATE DATABASE ${nombre}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${nombre}`;
  const pool = new Pool({ connectionString: url.toString() });
  return {
    pool,
    async borrar() {
      // el registro de actividad escribe sin esperar: se le da un momento antes de cerrar
      await new Promise((r) => setTimeout(r, 300));
      pool.on('error', () => {});
      await pool.end(); await admin.query(`DROP DATABASE ${nombre} WITH (FORCE)`); await admin.end();
    },
  };
}

async function servidor(pool, envExtra = {}, { correo, envApp = {} } = {}) {
  const cfg = leerConfig({ JWT_SECRET: SECRETO, FRONTEND_DIR: FRONT, PORTADAS_DIR: process.env.PORTADAS_DIR, ...envExtra });
  cfg.frontendDir = FRONT;
  await crearTablasBase(pool, cfg);
  await migrar(pool);
  const app = crearApp({ pool, cfg, env: envApp, ...(correo ? { correo } : {}) });
  const s = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${s.address().port}`;
  const api = async (metodo, ruta, { token, body, raw } = {}) => {
    const r = await fetch(base + ruta, {
      method: metodo,
      redirect: 'manual',
      headers: { ...(body || raw ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const texto = await r.text();
    let json = null;
    try { json = JSON.parse(texto); } catch {}
    return { status: r.status, json, texto, h: r.headers };
  };
  return { cfg, api, app, cerrar: () => new Promise((r) => s.close(r)) };
}

const opciones = { skip: !ADMIN_URL && 'falta TEST_PG_ADMIN_URL' };

const CLAVES = { ana: 'girasol-azul-17', beto: 'montana-roja-23', lucia: 'rio-verde-claro-31' };

test('instalación nueva: login, roles, libros propios y usuarios', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  const { cfg, api, cerrar } = await servidor(db.pool);
  t.after(cerrar);

  await t.test('las tablas se crean y las migraciones se pueden repetir', async () => {
    await crearTablasBase(db.pool, cfg);
    const archivos = await migrar(db.pool);
    assert.ok(archivos.length >= 5);
    const { rows } = await db.pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='libros'");
    const cols = rows.map((r) => r.column_name);
    for (const c of ['portada_url', 'formato', 'estado_lectura', 'leido_en', 'notas', 'categorias', 'isbn']) assert.ok(cols.includes(c), c);
  });

  const repo = repoUsuarios(db.pool, cfg);
  await repo.crear({ usuario: 'jurado', nombre: 'Jurado', rol: 'admin', hash: await bcrypt.hash('clave-admin-123', 12) });

  let admin;
  await t.test('login: correcto, contraseña mala y usuario inexistente', async () => {
    const mal = await api('POST', '/api/login', { body: { usuario: 'jurado', contrasena: 'otra-cosa-123' } });
    const nadie = await api('POST', '/api/login', { body: { usuario: 'nadie', contrasena: 'otra-cosa-123' } });
    assert.equal(mal.status, 401);
    assert.equal(nadie.status, 401);
    assert.equal(mal.json.error, nadie.json.error); // no revela si el usuario existe
    const ok = await api('POST', '/api/login', { body: { usuario: 'JURADO', contrasena: 'clave-admin-123' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.usuario.rol, 'admin');
    assert.ok(!('hash' in ok.json.usuario));
    admin = ok.json.token;
    const yo = await api('GET', '/api/yo', { token: admin });
    assert.deepEqual(Object.keys(yo.json.usuario).sort(), ['ciudad', 'correo', 'correoVerificado', 'creadoEn', 'estado', 'id', 'nombre', 'rol', 'ultimoAcceso', 'usuario']);
    assert.equal(yo.json.usuario.estado, 'activo'); // cuenta antigua (sin fila en «cuentas»): activa
  });

  await t.test('tokens raros, vencidos o sin firma correcta: 401', async () => {
    assert.equal((await api('GET', '/api/libros')).status, 401);
    const vencido = jwt.sign({ sub: '1', exp: Math.floor(Date.now() / 1000) - 10 }, SECRETO);
    const r = await api('GET', '/api/libros', { token: vencido });
    assert.equal(r.status, 401); assert.equal(r.json.codigo, 'vencida');
    assert.equal((await api('GET', '/api/libros', { token: jwt.sign({ sub: '1' }, 'otra-clave-de-32-caracteres-xxxxxxxx') })).status, 401);
    const sinFirma = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"1"}').toString('base64url')}.`;
    assert.equal((await api('GET', '/api/libros', { token: sinFirma })).status, 401);
  });

  const tokens = {};
  await t.test('el admin crea usuarios; se validan datos y duplicados', async () => {
    assert.equal((await api('POST', '/api/usuarios', { token: admin, body: { usuario: 'ana', rol: 'editor', contrasena: 'corta' } })).status, 400);
    assert.equal((await api('POST', '/api/usuarios', { token: admin, body: { usuario: 'a b', rol: 'editor', contrasena: 'suficiente-123' } })).status, 400);
    assert.equal((await api('POST', '/api/usuarios', { token: admin, body: { usuario: 'ana', rol: 'jefe', contrasena: 'suficiente-123' } })).status, 400);
    // la contraseña no puede contener el usuario
    assert.equal((await api('POST', '/api/usuarios', { token: admin, body: { usuario: 'ana', rol: 'editor', contrasena: 'clave-ana-1234' } })).status, 400);
    for (const [usuario, rol] of [['ana', 'editor'], ['beto', 'editor'], ['lucia', 'lector']]) {
      const r = await api('POST', '/api/usuarios', { token: admin, body: { usuario, nombre: usuario.toUpperCase(), rol, contrasena: CLAVES[usuario] } });
      assert.equal(r.status, 201, usuario);
      tokens[usuario] = (await api('POST', '/api/login', { body: { usuario, contrasena: CLAVES[usuario] } })).json.token;
    }
    assert.equal((await api('POST', '/api/usuarios', { token: admin, body: { usuario: 'ANA', rol: 'editor', contrasena: 'suficiente-123' } })).status, 409);
    const lista = await api('GET', '/api/usuarios', { token: admin });
    assert.equal(lista.json.usuarios.length, 4);
    assert.ok(!lista.texto.includes('$2'));
    assert.equal((await api('GET', '/api/usuarios', { token: tokens.ana })).status, 403);
  });

  let idLibro;
  await t.test('cada quien ve y cambia solo sus libros', async () => {
    const c = await api('POST', '/api/libros', { token: tokens.ana, body: { titulo: 'Natura', usuario_id: 1 } });
    assert.equal(c.status, 201);
    idLibro = c.json.id;
    assert.ok(!('usuario_id' in c.json));
    assert.equal((await api('GET', '/api/libros', { token: tokens.ana })).json.length, 1);
    assert.equal((await api('GET', '/api/libros', { token: tokens.beto })).json.length, 0);
    assert.equal((await api('GET', `/api/libros/${idLibro}`, { token: tokens.beto })).status, 404);
    assert.equal((await api('PUT', `/api/libros/${idLibro}`, { token: tokens.beto, body: { titulo: 'robado' } })).status, 404);
    assert.equal((await api('DELETE', `/api/libros/${idLibro}`, { token: tokens.beto })).status, 404);
    assert.equal((await api('GET', '/api/libros', { token: admin })).json.length, 0); // el admin tampoco ve libros ajenos
    // el mismo cuerpo que manda la estantería al guardar (toLibroRow)
    const completo = await api('POST', '/api/libros', { token: tokens.ana, body: {
      titulo: 'El diseño industrial reconsiderado', autor: 'Tomás Maldonado', descripcion: '', paginas: null, formato: 'fisico',
      estado_lectura: 'leyendo', nota_resumen: '', notas: [{ id: 'a1', text: 'p. 12', page: '12' }], categorias: ['Diseño'],
      portada_url: '', contraportada_url: '', portada_ratio: null, isbn: null, editorial: 'Gustavo Gili', via_foto: false,
      color_lomo: '#EDECEB', color_tinta: '#2b353b', lomo_url: '/portadas/lomo-1.jpg',
    } });
    assert.equal(completo.status, 201, completo.texto);
    assert.equal(completo.json.notas[0].text, 'p. 12');
    // el lomo de la foto del estante: foto y colores originales
    assert.equal(completo.json.color_lomo, '#edeceb');
    assert.equal(completo.json.color_tinta, '#2b353b');
    assert.equal(completo.json.lomo_url, '/portadas/lomo-1.jpg');
    const raro = await api('PUT', `/api/libros/${completo.json.id}`, { token: tokens.ana, body: { color_tinta: 'red;x', lomo_url: 'javascript:alert(1)' } });
    assert.equal(raro.status, 200, raro.texto);
    const visto = (await api('GET', `/api/libros/${completo.json.id}`, { token: tokens.ana })).json;
    assert.equal(visto.color_tinta, '#2b353b'); // un color inválido no se guarda
    assert.equal(visto.lomo_url, '');             // una URL no permitida queda vacía
    assert.equal((await api('DELETE', `/api/libros/${completo.json.id}`, { token: tokens.ana })).status, 200);
  });

  await t.test('lector: solo ve', async () => {
    assert.equal((await api('GET', '/api/libros', { token: tokens.lucia })).status, 200);
    assert.equal((await api('POST', '/api/libros', { token: tokens.lucia, body: { titulo: 'x' } })).status, 403);
    assert.equal((await api('PUT', `/api/libros/${idLibro}`, { token: tokens.lucia, body: { titulo: 'x' } })).status, 403);
  });

  await t.test('edición parcial y fecha de lectura', async () => {
    let r = await api('PUT', `/api/libros/${idLibro}`, { token: tokens.ana, body: { estado_lectura: 'leido', usuario_id: 99, leido_en: '1990-01-01', basura: 1 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.estado_lectura, 'leido');
    assert.ok(r.json.leido_en && !r.json.leido_en.startsWith('1990'));
    r = await api('PUT', `/api/libros/${idLibro}`, { token: tokens.ana, body: { estado_lectura: 'pendiente', categorias: ['Diseño', 'Diseño', 7] } });
    assert.equal(r.json.leido_en, null);
    assert.deepEqual(r.json.categorias, ['Diseño']);
    assert.equal(r.json.titulo, 'Natura');
    assert.equal((await api('PUT', `/api/libros/${idLibro}`, { token: tokens.ana, body: { titulo: '   ' } })).status, 400);
    assert.equal((await api('PUT', `/api/libros/${idLibro}`, { token: tokens.ana, body: { nada: 1 } })).status, 400);
    const { rows } = await db.pool.query('SELECT usuario_id FROM libros WHERE id = $1', [idLibro]);
    assert.notEqual(rows[0].usuario_id, 99);
  });

  await t.test('orden del estante: solo los propios, sin repetidos, y los nuevos al final', async () => {
    const crear = async (titulo, extra = {}) => String((await api('POST', '/api/libros', { token: tokens.ana, body: { titulo, ...extra } })).json.id);
    const a = String(idLibro), b = await crear('B'), c = await crear('C');
    const titulos = async () => (await api('GET', '/api/libros', { token: tokens.ana })).json.map((l) => l.titulo);
    const ordenar = (ids, token = tokens.ana) => api('PUT', '/api/libros/orden', { token, body: { ids } });
    assert.equal((await ordenar([c, a, b])).status, 200);
    assert.deepEqual(await titulos(), ['C', 'Natura', 'B']);
    const d = await crear('D'); // entra al final
    assert.deepEqual(await titulos(), ['C', 'Natura', 'B', 'D']);
    assert.equal((await ordenar([b, a, c])).status, 200); // no nombra a D: queda al final
    assert.deepEqual(await titulos(), ['B', 'Natura', 'C', 'D']);
    assert.equal((await ordenar([c, b, a], tokens.beto)).status, 200); // libros ajenos: no cambia nada
    assert.deepEqual(await titulos(), ['B', 'Natura', 'C', 'D']);
    for (const malo of [[], [a, a], ['x'], 'hola', undefined, [1e12]]) assert.equal((await ordenar(malo)).status, 400);
    assert.equal((await ordenar([a], tokens.lucia)).status, 403);
    for (const id of [b, c, d]) await api('DELETE', `/api/libros/${id}`, { token: tokens.ana });
  });

  await t.test('lista de deseos: se crea sin portada, se completa y pasa al final de la estantería', async () => {
    const r = await api('POST', '/api/libros', { token: tokens.ana, body: { titulo: 'La vorágine', deseo: true, quien: 'Una amiga', prio: 'alta', nota: 'Por la selva' } });
    assert.equal(r.status, 201);
    assert.deepEqual([r.json.deseo, r.json.quien, r.json.prio, r.json.nota, r.json.portada_url], [true, 'Una amiga', 'alta', 'Por la selva', '']);
    const normal = (await api('GET', `/api/libros/${idLibro}`, { token: tokens.ana })).json;
    assert.equal(normal.deseo, false); // los libros de siempre no son deseos
    const cuenta = async () => (await api('GET', '/api/usuarios', { token: admin })).json.usuarios.find((u) => u.usuario === 'ana').libros;
    assert.equal(await cuenta(), 1);
    const editar = (body) => api('PUT', `/api/libros/${r.json.id}`, { token: tokens.ana, body });
    assert.equal((await editar({ portada_url: '/portadas/v.jpg', orden_estante: 1 })).json.portada_url, '/portadas/v.jpg');
    const ya = (await editar({ deseo: false })).json;
    assert.deepEqual([ya.deseo, ya.orden_estante, ya.quien], [false, null, 'Una amiga']);
    assert.equal(await cuenta(), 2);
    assert.equal((await editar({ deseo: 'sí' })).status, 400);
    await api('DELETE', `/api/libros/${r.json.id}`, { token: tokens.ana });
  });

  await t.test('ciudad: cada quien guarda la suya, el admin la ve y se puede borrar', async () => {
    const poner = (ciudad, token = tokens.lucia) => api('PUT', '/api/yo', { token, body: { ciudad, rol: 'admin' } });
    const r = await poner('  Bogotá \n <b>D.C.  ');
    assert.equal(r.status, 200);
    assert.equal(r.json.usuario.ciudad, 'Bogotá b D.C.');
    assert.equal(r.json.usuario.rol, 'lector'); // nada más cambia
    const lista = (await api('GET', '/api/usuarios', { token: admin })).json.usuarios;
    assert.equal(lista.find((u) => u.usuario === 'lucia').ciudad, 'Bogotá b D.C.');
    assert.equal(lista.find((u) => u.usuario === 'ana').ciudad, '');
    assert.equal((await poner('')).json.usuario.ciudad, '');
    assert.equal((await poner(5)).status, 400);
    assert.equal((await api('PUT', '/api/yo', { body: { ciudad: 'x' } })).status, 401);
  });

  await t.test('cambiar el rol o borrar un usuario aplica de inmediato a su sesión', async () => {
    const ana = (await api('GET', '/api/yo', { token: tokens.ana })).json.usuario;
    assert.equal((await api('PATCH', `/api/usuarios/${ana.id}`, { token: admin, body: { rol: 'lector' } })).status, 200);
    assert.equal((await api('POST', '/api/libros', { token: tokens.ana, body: { titulo: 'otro' } })).status, 403);
    const beto = (await api('GET', '/api/yo', { token: tokens.beto })).json.usuario;
    assert.equal((await api('DELETE', `/api/usuarios/${beto.id}`, { token: admin })).status, 200);
    assert.equal((await api('GET', '/api/libros', { token: tokens.beto })).status, 401);
  });

  await t.test('siempre queda un admin y nadie se borra a sí mismo', async () => {
    const yo = (await api('GET', '/api/yo', { token: admin })).json.usuario;
    assert.equal((await api('DELETE', `/api/usuarios/${yo.id}`, { token: admin })).status, 409);
    assert.equal((await api('PATCH', `/api/usuarios/${yo.id}`, { token: admin, body: { rol: 'editor' } })).status, 409);
  });

  await t.test('cambiar la propia contraseña', async () => {
    assert.equal((await api('POST', '/api/yo/contrasena', { token: tokens.lucia, body: { actual: 'mal-mal-mal-1', nueva: 'otro-camino-largo-8' } })).status, 400);
    assert.equal((await api('POST', '/api/yo/contrasena', { token: tokens.lucia, body: { actual: CLAVES.lucia, nueva: 'corta' } })).status, 400);
    assert.equal((await api('POST', '/api/yo/contrasena', { token: tokens.lucia, body: { actual: CLAVES.lucia, nueva: 'password123' } })).status, 400); // común
    const cambio = await api('POST', '/api/yo/contrasena', { token: tokens.lucia, body: { actual: CLAVES.lucia, nueva: 'otro-camino-largo-8' } });
    assert.equal(cambio.status, 200);
    assert.equal((await api('POST', '/api/login', { body: { usuario: 'lucia', contrasena: CLAVES.lucia } })).status, 401);
    assert.equal((await api('POST', '/api/login', { body: { usuario: 'lucia', contrasena: 'otro-camino-largo-8' } })).status, 200);
    // la sesión de antes del cambio se cierra; la que devolvió el cambio sigue
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await api('GET', '/api/yo', { token: tokens.lucia })).status, 401);
    assert.equal((await api('GET', '/api/yo', { token: cambio.json.token })).status, 200);
  });

  await t.test('frontend, fotos y errores', async () => {
    const html = await api('GET', '/');
    assert.equal(html.status, 200);
    const csp = html.h.get('content-security-policy');
    assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(csp, /frame-ancestors 'self'/);
    assert.equal(html.h.get('x-content-type-options'), 'nosniff');
    assert.equal((await api('GET', '/cualquier/ruta')).status, 200); // la app maneja sus rutas
    const vieja = await api('GET', '/estanteria/');
    assert.equal(vieja.status, 301); assert.equal(vieja.h.get('location'), '/');
    const no = await api('GET', '/api/no-existe');
    assert.equal(no.status, 404); assert.ok(no.json);
    assert.equal((await api('GET', '/api/libros')).h.get('cache-control'), 'no-store');
    const roto = await api('POST', '/api/login', { raw: '{roto' });
    assert.equal(roto.status, 400); assert.ok(!/Unexpected|JSON\.parse|at /.test(roto.texto));
    fs.mkdirSync(process.env.PORTADAS_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.PORTADAS_DIR, 'a.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
    const foto = await api('GET', '/portadas/a.jpg');
    assert.equal(foto.status, 200); assert.match(foto.h.get('content-security-policy'), /sandbox/);
    assert.equal((await api('GET', '/api/salud')).json.ok, true);
  });
});

test('login: 5 intentos por minuto por IP', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  const { api, cerrar } = await servidor(db.pool);
  t.after(cerrar);
  const estados = [];
  for (let i = 0; i < 6; i++) estados.push((await api('POST', '/api/login', { body: { usuario: 'x', contrasena: 'y-y-y-y-y-y' } })).status);
  assert.deepEqual(estados, [401, 401, 401, 401, 401, 429]);
});

test('login: muchos intentos a la vez no pasan el límite', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  const { api, cerrar } = await servidor(db.pool);
  t.after(cerrar);
  const r = await Promise.all(Array.from({ length: 15 }, () => api('POST', '/api/login', { body: { usuario: 'x', contrasena: 'y-y-y-y-y-y' } })));
  assert.equal(r.filter((x) => x.status === 401).length, 5);
  assert.equal(r.filter((x) => x.status === 429).length, 10);
});

test('login: entrar bien no gasta intentos', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  const { cfg, api, cerrar } = await servidor(db.pool);
  t.after(cerrar);
  await repoUsuarios(db.pool, cfg).crear({ usuario: 'ana', rol: 'editor', hash: await bcrypt.hash(CLAVES.ana, 4) });
  for (let i = 0; i < 8; i++) assert.equal((await api('POST', '/api/login', { body: { usuario: 'ana', contrasena: CLAVES.ana } })).status, 200);
});

test('restablecer contraseña: la respuesta no dice si el correo tiene cuenta', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  const { cfg, api, cerrar } = await servidor(db.pool);
  t.after(cerrar);
  const repo = repoUsuarios(db.pool, cfg);
  const u = await repo.crear({ usuario: 'maria', rol: 'editor', hash: await bcrypt.hash(CLAVES.ana, 4) });
  await repo.guardarCuenta(u.id, { correo: 'maria@correo.co', estado: 'activo' });
  for (const nueva of ['corta', 'clave-de-maria-77', 'puente-de-piedra-5']) {
    const [si, no] = await Promise.all(['maria@correo.co', 'marta@correo.co'].map((correo) =>
      api('POST', '/api/clave/restablecer', { body: { correo, codigo: '000000', nueva } })));
    assert.equal(si.status, 400);
    if (nueva !== 'clave-de-maria-77') assert.deepEqual(si.json, no.json);
    else assert.equal(si.json.codigo, 'datos'); // contiene el correo que escribió la persona: no revela nada
  }
});

test('fotos: se borran con el libro si nadie más las usa, hay tope y se limpian las sueltas', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  const { cfg, api, app, cerrar } = await servidor(db.pool, {}, { envApp: { FOTOS_MB_POR_USUARIO: '1' } });
  t.after(cerrar);
  await repoUsuarios(db.pool, cfg).crear({ usuario: 'ana', rol: 'editor', hash: await bcrypt.hash(CLAVES.ana, 4) });
  const token = (await api('POST', '/api/login', { body: { usuario: 'ana', contrasena: CLAVES.ana } })).json.token;
  const subir = (bytes) => {
    const b = Buffer.alloc(bytes); b.set([0xff, 0xd8, 0xff]);
    return api('POST', '/api/portadas', { token, body: { imagen: `data:image/jpeg;base64,${b.toString('base64')}` } });
  };
  const hay = (url) => fs.existsSync(path.join(process.env.PORTADAS_DIR, path.basename(url)));
  const url = (await subir(400 * 1024)).json.url;
  const libro = async () => (await api('POST', '/api/libros', { token, body: { titulo: 'Con foto', portada_url: url } })).json.id;
  const [a, b] = [await libro(), await libro()];
  await api('DELETE', `/api/libros/${a}`, { token });
  assert.ok(hay(url)); // el otro libro la usa
  await api('DELETE', `/api/libros/${b}`, { token });
  assert.ok(!hay(url));
  const u1 = (await subir(600 * 1024)).json.url;
  const lleno = await subir(600 * 1024);
  assert.equal(lleno.status, 413); assert.equal(lleno.json.codigo, 'sin_espacio');
  // limpieza diaria: solo las anotadas hace más de un día y sin libro
  await app.locals.fotos.limpiar();
  assert.ok(hay(u1));
  await db.pool.query("UPDATE fotos SET creado_en = now() - interval '2 days'");
  const vieja = path.join(process.env.PORTADAS_DIR, 'anterior.jpg');
  fs.writeFileSync(vieja, 'x'); // foto de antes de la tabla: no se toca
  await app.locals.fotos.limpiar();
  assert.ok(!hay(u1)); assert.ok(fs.existsSync(vieja));
  assert.equal((await api('GET', '/api/libros/9999999999', { token })).status, 404);
});

test('servidor existente: tabla de usuarios propia, roles con otro nombre y hashes viejos', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  await db.pool.query(`
    CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT, role TEXT, name TEXT);
    CREATE TABLE libros (id SERIAL PRIMARY KEY, usuario_id INT REFERENCES users(id), titulo TEXT NOT NULL, autor TEXT,
      quien TEXT, prio INT, genero TEXT, nota TEXT, comprado BOOLEAN, fecha TIMESTAMP DEFAULT now());
  `);
  const viejo = bcrypt.hashSync('clave-de-siempre', 10);
  await db.pool.query("INSERT INTO users (email, password_hash, role, name) VALUES ('jurado@correo.co', $1, 'administrador', 'Jurado'), ('otro@correo.co', $1, 'editor', 'Otro')", [viejo]);
  await db.pool.query("INSERT INTO libros (usuario_id, titulo, genero, prio) VALUES (1, 'El idiota', 'Literatura universal', 2)");
  const env = {
    USUARIOS_TABLA: 'users', USUARIOS_LOGIN: 'email', USUARIOS_HASH: 'password_hash', USUARIOS_ROL: 'role', USUARIOS_NOMBRE: 'name',
    ROL_ADMIN: 'administrador',
  };
  const { api, cerrar } = await servidor(db.pool, env);
  t.after(cerrar);

  assert.equal((await db.pool.query("SELECT to_regclass('public.usuarios') AS t")).rows[0].t, null); // no creó otra tabla
  const r = await api('POST', '/api/login', { body: { usuario: 'Jurado@Correo.co', contrasena: 'clave-de-siempre' } });
  assert.equal(r.status, 200);
  const { id, usuario, nombre, rol, estado } = r.json.usuario;
  assert.deepEqual({ id, usuario, nombre, rol, estado }, { id: 1, usuario: 'jurado@correo.co', nombre: 'Jurado', rol: 'admin', estado: 'activo' });
  await new Promise((s) => setTimeout(s, 300));
  const { rows } = await db.pool.query('SELECT password_hash FROM users WHERE id = 1');
  assert.equal(bcrypt.getRounds(rows[0].password_hash), 12); // se rehízo con costo 12
  const libros = await api('GET', '/api/libros', { token: r.json.token });
  assert.equal(libros.json[0].titulo, 'El idiota');
  assert.equal(libros.json[0].formato, 'fisico'); // las migraciones agregaron las columnas nuevas
  // crear un usuario guarda el rol con el nombre que usa la base
  const c = await api('POST', '/api/usuarios', { token: r.json.token, body: { usuario: 'prueba@correo.co', rol: 'admin', contrasena: 'clave-prueba-123' } });
  assert.equal(c.status, 201);
  assert.equal((await db.pool.query('SELECT role FROM users WHERE id = $1', [c.json.usuario.id])).rows[0].role, 'administrador');
  // borrar a quien tiene libros: no se puede (llave foránea), se explica
  const b = await api('DELETE', '/api/usuarios/1', { token: c.json.token ?? (await api('POST', '/api/login', { body: { usuario: 'prueba@correo.co', contrasena: 'clave-prueba-123' } })).json.token });
  assert.equal(b.status, 409); assert.equal(b.json.codigo, 'tiene_libros');

  await t.test('si la tabla configurada no existe, no arranca', async () => {
    const cfg = leerConfig({ JWT_SECRET: SECRETO, USUARIOS_TABLA: 'no_existe' });
    await assert.rejects(crearTablasBase(db.pool, cfg), /No existe la tabla de usuarios "no_existe"/);
  });
});

test('lectura con IA: JSON cortado y lomos del estante', () => {
  const { extraerJson, limpiarLomos } = require('../estanteria-routes');
  assert.deepEqual(extraerJson('```json\n{"a":1}\n```'), { a: 1 });
  // cortada por el límite de tokens dentro del último texto
  assert.equal(extraerJson('{"titulo":"X","recorte":{"x":0},"texto_visible":"hola mun').texto_visible, 'hola mun');
  // cortada a mitad de un libro: se conservan los completos
  const r = extraerJson('{"libros":[{"titulo":"A","caja":{"x":0.1}},{"titulo":"B","caja":{"x":0.2}},{"titulo":"C","ca');
  assert.deepEqual(r.libros.map((l) => l.titulo), ['A', 'B']);
  assert.throws(() => extraerJson('sin json'));
  const l = limpiarLomos({ libros: [
    { titulo: '  Hiperespacio ', autor: 'Michio Kaku', caja: { x: '0.83', y: 0.28, w: 0.1, h: 0.44 }, categorias: ['Ciencia', 3], confianza: 'alta' },
    { titulo: 1984, caja: { x: 'a', y: 0, w: 1, h: 1 } },
    { titulo: '', autor: 'nadie' },
  ] });
  assert.equal(l.length, 2);
  assert.deepEqual(l[0], { titulo: 'Hiperespacio', autor: 'Michio Kaku', editorial: null, caja: { x: 0.83, y: 0.28, w: 0.1, h: 0.44 }, categorias: ['Ciencia'], confianza: 'alta' });
  assert.equal(l[1].titulo, '1984');
  assert.equal(l[1].caja, null);
});

test('configuración: secreto corto o nombres raros no arrancan', () => {
  assert.throws(() => leerConfig({ JWT_SECRET: 'corto' }), /JWT_SECRET/);
  assert.throws(() => leerConfig({ JWT_SECRET: SECRETO, USUARIOS_TABLA: 'users; DROP TABLE libros' }), /USUARIOS_TABLA/);
});


test('cuentas: registro con aprobación, correo, recuperación, bloqueo, maestro, exportar y actividad', opciones, async (t) => {
  const db = await baseTemporal();
  t.after(() => db.borrar());
  const enviados = [];
  const correo = { disponible: true, enviar: async (m) => { enviados.push(m); } };
  const { cfg, api, cerrar } = await servidor(db.pool, {}, { correo, envApp: { REGISTRO_POR_HORA: '50' } });
  t.after(cerrar);
  const repo = repoUsuarios(db.pool, cfg);
  const CLAVE_ADMIN = 'estante-de-roble-9';
  const yo = await repo.crear({ usuario: 'jurado', nombre: 'Jurado', rol: 'admin', hash: await bcrypt.hash(CLAVE_ADMIN, 12) });
  await repo.guardarCuenta(yo.id, { correo: 'jurado@correo.co', correo_verificado: true, estado: 'activo' });
  const admin = (await api('POST', '/api/login', { body: { usuario: 'jurado', contrasena: CLAVE_ADMIN } })).json.token;
  const codigoPara = (para) => {
    const m = [...enviados].reverse().find((x) => x.para === para && /\b\d{6}\b/.test(x.texto));
    return m ? /\b(\d{6})\b/.exec(m.texto)[1] : null;
  };
  const MARIA = { nombre: 'María Gómez', ciudad: ' Cali <b> ', usuario: 'maria', correo: 'Maria@Correo.co', contrasena: 'cometa-sobre-el-rio', acepto: true };
  let tokMaria;

  await t.test('el registro empieza cerrado y solo el admin lo abre', async () => {
    const e = await api('GET', '/api/registro/estado');
    assert.deepEqual(e.json, { abierto: false, correo: true });
    const r = await api('POST', '/api/registro', { body: MARIA });
    assert.equal(r.status, 403); assert.equal(r.json.codigo, 'cerrado');
    assert.equal((await api('PUT', '/api/admin/ajustes', { body: { registro_abierto: true } })).status, 401);
    assert.equal((await api('PUT', '/api/admin/ajustes', { token: admin, body: { registro_abierto: 'si' } })).status, 400);
    assert.equal((await api('PUT', '/api/admin/ajustes', { token: admin, body: { registro_abierto: true } })).status, 200);
    assert.equal((await api('GET', '/api/registro/estado')).json.abierto, true);
  });

  await t.test('registro: datos, contraseña segura, autorización de datos y trampa para robots', async () => {
    const mal = (cambio) => api('POST', '/api/registro', { body: { ...MARIA, ...cambio } });
    assert.equal((await mal({ contrasena: 'password123' })).status, 400);
    assert.equal((await mal({ contrasena: 'maria-cometa-rio' })).status, 400); // contiene el usuario
    assert.equal((await mal({ correo: 'no-es-correo' })).status, 400);
    assert.equal((await mal({ acepto: false })).status, 400);
    const bot = await api('POST', '/api/registro', { body: { ...MARIA, usuario: 'robot', correo: 'robot@x.co', sitio_web: 'http://spam' } });
    assert.equal(bot.status, 201); // parece que salió bien, pero no se crea nada
    assert.equal(await repo.porNombre('robot'), null);
  });

  await t.test('pedir cuenta: queda pendiente, llega el código y se avisa al admin', async () => {
    const r = await api('POST', '/api/registro', { body: MARIA });
    assert.equal(r.status, 201); assert.deepEqual(r.json, { ok: true, verificar: true });
    const u = await repo.porNombre('maria');
    assert.equal(u.estado, 'pendiente'); assert.equal(u.correo, 'maria@correo.co'); assert.equal(u.ciudad, 'Cali b'); assert.equal(u.rol, 'lector');
    const codigo = codigoPara('maria@correo.co');
    assert.match(codigo, /^\d{6}$/);
    assert.ok(enviados.some((m) => m.para === 'jurado@correo.co' && /pidió una cuenta/.test(m.texto)));
    // en la base solo hay una huella, nunca el código
    const { rows } = await db.pool.query('SELECT huella FROM codigos_correo WHERE usuario_id = $1', [u.id]);
    assert.equal(rows.length, 1); assert.ok(!rows[0].huella.includes(codigo)); assert.equal(rows[0].huella.length, 64);
    const { rows: [c] } = await db.pool.query('SELECT acepto_datos_en FROM cuentas WHERE usuario_id = $1', [u.id]);
    assert.ok(c.acepto_datos_en); // queda la fecha de la autorización
  });

  await t.test('sin aprobar no entra; el mensaje de pendiente solo sale con la contraseña correcta', async () => {
    const bien = await api('POST', '/api/login', { body: { usuario: 'maria', contrasena: MARIA.contrasena } });
    assert.equal(bien.status, 403); assert.equal(bien.json.codigo, 'pendiente'); assert.ok(!bien.json.token);
    const mal = await api('POST', '/api/login', { body: { usuario: 'maria', contrasena: 'otra-cosa-larga-1' } });
    assert.equal(mal.status, 401); assert.equal(mal.json.codigo, 'credenciales');
  });

  await t.test('verificar el correo: código errado, correcto y no reutilizable', async () => {
    assert.equal((await api('POST', '/api/registro/verificar', { body: { correo: 'maria@correo.co', codigo: '000000' } })).status, 400);
    const ok = await api('POST', '/api/registro/verificar', { body: { correo: 'MARIA@correo.co', codigo: codigoPara('maria@correo.co') } });
    assert.equal(ok.status, 200); assert.equal(ok.json.pendiente, true);
    assert.equal((await repo.porNombre('maria')).correoVerificado, true);
    assert.equal((await api('POST', '/api/registro/verificar', { body: { correo: 'maria@correo.co', codigo: codigoPara('maria@correo.co') } })).status, 400);
  });

  await t.test('correo o usuario repetidos: el correo no se revela; el usuario sí', async () => {
    const antes = enviados.length;
    const r = await api('POST', '/api/registro', { body: { ...MARIA, usuario: 'otra_maria' } });
    assert.equal(r.status, 201); assert.deepEqual(r.json, { ok: true, verificar: true }); // igual que si fuera nuevo
    assert.equal(await repo.porNombre('otra_maria'), null);
    assert.ok(enviados.slice(antes).some((m) => m.para === 'maria@correo.co' && /intentó crear una cuenta/.test(m.subject || m.asunto)));
    assert.equal((await api('POST', '/api/registro', { body: { ...MARIA, correo: 'nueva@correo.co' } })).status, 409);
  });

  await t.test('nadie bloquea ni suplanta a otro con su correo o su usuario', async () => {
    const clave = 'lampara-verde-88';
    await repo.crear({ usuario: 'dueno@correo.co', rol: 'editor', hash: await bcrypt.hash(clave, 4) });
    const entra = () => api('POST', '/api/login', { body: { usuario: 'dueno@correo.co', contrasena: clave } });
    const r = await api('POST', '/api/registro', { body: { ...MARIA, usuario: 'intruso', correo: 'dueno@correo.co' } });
    assert.equal(r.status, 201); assert.deepEqual(r.json, { ok: true, verificar: true });
    assert.equal(await repo.porNombre('intruso'), null);
    // usuario con forma de correo ajeno: misma respuesta exista o no
    for (const usuario of ['maria@correo.co', 'nadie-aqui@correo.co']) {
      const x = await api('POST', '/api/registro', { body: { ...MARIA, usuario, correo: 'nueva@correo.co' } });
      assert.equal(x.status, 400);
    }
    assert.equal((await api('POST', '/api/usuarios', { token: admin, body: { usuario: 'maria@correo.co', rol: 'editor', contrasena: clave } })).status, 409);
    assert.equal((await api('POST', '/api/usuarios', { token: admin, body: { usuario: 'otra', correo: 'dueno@correo.co', rol: 'editor', contrasena: clave } })).status, 409);
    // aunque ya hubiera un choque en la base, el usuario manda
    const m = await repo.porNombre('maria');
    await repo.guardarCuenta(m.id, { correo: 'dueno@correo.co' });
    assert.equal((await entra()).status, 200);
    await repo.guardarCuenta(m.id, { correo: 'maria@correo.co' });
    await repo.borrar((await repo.porNombre('dueno@correo.co')).id);
  });

  await t.test('el admin aprueba (y solo el admin); la persona entra', async () => {
    const lista = await api('GET', '/api/usuarios', { token: admin });
    assert.equal(lista.json.usuarios[0].usuario, 'maria'); // las pendientes van primero
    assert.equal(lista.json.usuarios[0].estado, 'pendiente');
    assert.ok(!lista.texto.includes('$2') && !lista.texto.includes('sesionesDesde'));
    const id = lista.json.usuarios[0].id;
    assert.equal((await api('POST', `/api/usuarios/${id}/aprobar`, { body: { rol: 'editor' } })).status, 401);
    const ap = await api('POST', `/api/usuarios/${id}/aprobar`, { token: admin, body: { rol: 'editor' } });
    assert.equal(ap.status, 200); assert.equal(ap.json.usuario.estado, 'activo'); assert.equal(ap.json.usuario.rol, 'editor');
    assert.ok(enviados.some((m) => m.para === 'maria@correo.co' && /aprobada/.test(m.asunto)));
    assert.equal((await api('POST', `/api/usuarios/${id}/aprobar`, { token: admin })).status, 404); // ya no está pendiente
    const login = await api('POST', '/api/login', { body: { usuario: 'maria@correo.co', contrasena: MARIA.contrasena } }); // también con el correo
    assert.equal(login.status, 200);
    tokMaria = login.json.token;
    assert.equal((await api('POST', `/api/usuarios/${id}/aprobar`, { token: tokMaria })).status, 403);
  });

  await t.test('rechazar borra la solicitud', async () => {
    assert.equal((await api('POST', '/api/registro', { body: { nombre: 'Pedro', usuario: 'pedro', correo: 'pedro@correo.co', contrasena: 'hojas-de-otono-77', acepto: true } })).status, 201);
    const p = await repo.porNombre('pedro');
    assert.equal((await api('POST', `/api/usuarios/${p.id}/rechazar`, { token: admin })).status, 200);
    assert.equal(await repo.porNombre('pedro'), null);
    assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM cuentas WHERE usuario_id = $1', [p.id])).rows[0].n, 0);
  });

  await t.test('olvidé mi contraseña: respuesta igual, intentos limitados, cierra sesiones', async () => {
    const nadie = await api('POST', '/api/clave/olvido', { body: { correo: 'nadie@correo.co' } });
    const alguien = await api('POST', '/api/clave/olvido', { body: { correo: 'maria@correo.co' } });
    assert.equal(nadie.status, 200); assert.deepEqual(nadie.json, alguien.json); // no revela si existe
    const c1 = codigoPara('maria@correo.co');
    for (let i = 0; i < 5; i++) {
      assert.equal((await api('POST', '/api/clave/restablecer', { body: { correo: 'maria@correo.co', codigo: '123456', nueva: 'puente-de-piedra-5' } })).status, 400);
    }
    // 5 intentos fallidos: el código correcto ya no sirve
    assert.equal((await api('POST', '/api/clave/restablecer', { body: { correo: 'maria@correo.co', codigo: c1, nueva: 'puente-de-piedra-5' } })).status, 400);
    // un código nuevo (se simula que pasó un minuto)
    await db.pool.query("UPDATE codigos_correo SET creado_en = creado_en - interval '2 minutes'");
    await api('POST', '/api/clave/olvido', { body: { correo: 'maria@correo.co' } });
    const c2 = codigoPara('maria@correo.co');
    assert.notEqual(c2, c1);
    // contraseña débil: no gasta el código
    assert.equal((await api('POST', '/api/clave/restablecer', { body: { correo: 'maria@correo.co', codigo: c2, nueva: '1234567890' } })).json.codigo, 'datos');
    await new Promise((r) => setTimeout(r, 1100));
    const ok = await api('POST', '/api/clave/restablecer', { body: { correo: 'maria@correo.co', codigo: c2, nueva: 'puente-de-piedra-5' } });
    assert.equal(ok.status, 200);
    assert.equal((await api('POST', '/api/clave/restablecer', { body: { correo: 'maria@correo.co', codigo: c2, nueva: 'otro-puente-largo-6' } })).status, 400); // un solo uso
    assert.equal((await api('GET', '/api/yo', { token: tokMaria })).status, 401); // la sesión vieja se cerró
    const login = await api('POST', '/api/login', { body: { usuario: 'maria', contrasena: 'puente-de-piedra-5' } });
    assert.equal(login.status, 200);
    tokMaria = login.json.token;
  });

  await t.test('bloquear corta la sesión de inmediato; no se puede bloquear a sí mismo', async () => {
    const id = (await repo.porNombre('maria')).id;
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await api('PATCH', `/api/usuarios/${id}`, { token: admin, body: { estado: 'bloqueado' } })).status, 200);
    const r = await api('GET', '/api/libros', { token: tokMaria });
    assert.equal(r.status, 401); assert.equal(r.json.codigo, 'cuenta_inactiva');
    assert.equal((await api('POST', '/api/login', { body: { usuario: 'maria', contrasena: 'puente-de-piedra-5' } })).json.codigo, 'inactiva');
    assert.equal((await api('PATCH', `/api/usuarios/${yo.id}`, { token: admin, body: { estado: 'bloqueado' } })).status, 409);
    assert.equal((await api('PATCH', `/api/usuarios/${id}`, { token: admin, body: { estado: 'activo' } })).status, 200);
    tokMaria = (await api('POST', '/api/login', { body: { usuario: 'maria', contrasena: 'puente-de-piedra-5' } })).json.token;
    assert.ok(tokMaria);
  });

  let idMaria;
  await t.test('maestro de libros: todos los libros, filtros, editar, mover y borrar (solo admin)', async () => {
    for (const titulo of ['Cien años de soledad', '=HYPERLINK("http://malo.co","clic")']) {
      assert.equal((await api('POST', '/api/libros', { token: tokMaria, body: { titulo, autor: 'García' } })).status, 201);
    }
    assert.equal((await api('POST', '/api/libros', { token: admin, body: { titulo: 'Rayuela', autor: 'Cortázar' } })).status, 201);
    assert.equal((await api('GET', '/api/admin/libros', { token: tokMaria })).status, 403);
    assert.equal((await api('GET', '/api/admin/libros')).status, 401);
    const todo = await api('GET', '/api/admin/libros?orden=usuario', { token: admin });
    assert.equal(todo.json.total, 3);
    assert.deepEqual(todo.json.libros.map((l) => l.dueno), ['jurado', 'maria', 'maria']);
    assert.equal((await api('GET', '/api/admin/libros?q=soledad', { token: admin })).json.total, 1);
    assert.equal((await api('GET', '/api/admin/libros?q=%25', { token: admin })).json.total, 0); // % se busca como texto
    idMaria = (await repo.porNombre('maria')).id;
    assert.equal((await api('GET', `/api/admin/libros?usuario=${idMaria}`, { token: admin })).json.total, 2);
    const libro = todo.json.libros.find((l) => l.titulo === 'Cien años de soledad');
    const ed = await api('PUT', `/api/admin/libros/${libro.id}`, { token: admin, body: { titulo: 'Cien años de soledad (ed. 50 años)', usuario_id: 'x' } });
    assert.equal(ed.status, 400);
    const ed2 = await api('PUT', `/api/admin/libros/${libro.id}`, { token: admin, body: { titulo: 'Cien años de soledad (ed. 50 años)', estado_lectura: 'leido', usuario_id: '999' } });
    assert.equal(ed2.status, 400); // ese usuario no existe
    const ed3 = await api('PUT', `/api/admin/libros/${libro.id}`, { token: admin, body: { titulo: 'Cien años de soledad (ed. 50 años)', estado_lectura: 'leido', rol: 'admin', usuario: 'hack' } });
    assert.equal(ed3.status, 200); assert.equal(ed3.json.estado_lectura, 'leido'); assert.ok(ed3.json.leido_en);
    // María ve el cambio en su estantería
    assert.ok((await api('GET', '/api/libros', { token: tokMaria })).json.some((l) => l.titulo === 'Cien años de soledad (ed. 50 años)'));
    const rayuela = todo.json.libros.find((l) => l.titulo === 'Rayuela');
    assert.equal((await api('DELETE', `/api/admin/libros/${rayuela.id}`, { token: tokMaria })).status, 403);
    assert.equal((await api('DELETE', `/api/admin/libros/${rayuela.id}`, { token: admin })).status, 200);
    assert.equal((await api('DELETE', `/api/admin/libros/${rayuela.id}`, { token: admin })).status, 404);
  });

  await t.test('exportar: CSV para Excel sin fórmulas peligrosas, JSON sin contraseñas', async () => {
    assert.equal((await api('GET', '/api/admin/exportar?formato=csv', { token: tokMaria })).status, 403);
    const c = await api('GET', '/api/admin/exportar?formato=csv', { token: admin });
    assert.equal(c.status, 200);
    assert.match(c.h.get('content-disposition'), /^attachment; filename="mi-biblioteca-libros-\d{4}-\d{2}-\d{2}\.csv"$/);
    assert.match(c.h.get('content-type'), /text\/csv/);
    assert.ok(c.texto.startsWith('"ID";"Usuario";"Título"') || c.texto.startsWith('\uFEFF"ID"'));
    assert.ok(c.texto.includes('"\'=HYPERLINK(""http://malo.co"",""clic"")"')); // queda como texto en Excel
    assert.ok(!/;"=HYPERLINK/.test(c.texto));
    const j = await api('GET', '/api/admin/exportar?formato=json', { token: admin });
    assert.equal(j.status, 200);
    assert.equal(j.json.libros.length, 2); assert.ok(j.json.usuarios.length >= 2);
    for (const prohibido of ['$2', 'password', 'hash', 'sesionesDesde', 'huella']) assert.ok(!j.texto.includes(prohibido), prohibido);
  });

  await t.test('actividad: queda lo importante, sin contraseñas ni códigos, y solo la ve el admin', async () => {
    await api('POST', '/api/login', { body: { usuario: 'no-existe', contrasena: 'clave-secreta-xyz' } });
    assert.equal((await api('GET', '/api/admin/actividad', { token: tokMaria })).status, 403);
    // la API responde sin esperar a que la actividad se guarde: se consulta hasta que aparezca (máx. 5 s)
    const intentoAnonimo = (r) => r.json.actividad?.find((x) => x.accion === 'ingreso_fallido' && x.usuario_id === null);
    let a = await api('GET', '/api/admin/actividad?por=200', { token: admin });
    for (let i = 0; i < 50 && a.status === 200 && !intentoAnonimo(a); i++) {
      await new Promise((r) => setTimeout(r, 100));
      a = await api('GET', '/api/admin/actividad?por=200', { token: admin });
    }
    assert.equal(a.status, 200);
    const acciones = new Set(a.json.actividad.map((x) => x.accion));
    for (const ac of ['registro', 'correo_verificado', 'ingreso', 'ingreso_pendiente', 'ingreso_fallido', 'usuario_aprobado',
      'usuario_rechazado', 'clave_olvido', 'clave_restablecida', 'usuario_bloqueado', 'usuario_desbloqueado', 'libro_creado',
      'admin_libro_editado', 'admin_libro_borrado', 'exportar_libros', 'ajustes_cambiados']) assert.ok(acciones.has(ac), ac);
    const todo = JSON.stringify(a.json);
    for (const secreto of [CLAVE_ADMIN, MARIA.contrasena, 'puente-de-piedra-5', 'clave-secreta-xyz', 'no-existe']) assert.ok(!todo.includes(secreto), secreto);
    const fallido = intentoAnonimo(a);
    assert.ok(fallido, 'falta el ingreso fallido sin cuenta');
    assert.deepEqual(fallido.detalle, { cuenta_existe: false });
    const f = await api('GET', `/api/admin/actividad?accion=libro_creado&usuario=${idMaria}`, { token: admin });
    assert.equal(f.json.total, 2);
    assert.equal((await api('GET', '/api/admin/actividad?accion=drop table', { token: admin })).status, 200); // filtro raro: se ignora
    const csvAct = await api('GET', '/api/admin/actividad/exportar', { token: admin });
    assert.equal(csvAct.status, 200); assert.ok(csvAct.texto.includes('"usuario_aprobado"'));
  });

  await t.test('uso de la app: cifras para el tablero', async () => {
    const u = await api('GET', '/api/admin/uso', { token: admin });
    assert.equal(u.status, 200);
    assert.equal(u.json.usuarios.total, 2); assert.ok(u.json.usuarios.activos7 >= 2);
    assert.equal(u.json.libros.total, 2);
    assert.equal(u.json.porDia.length, 30);
    assert.ok(u.json.ingresosFallidos7 >= 2);
    assert.equal((await api('GET', '/api/admin/uso', { token: tokMaria })).status, 403);
  });

  await t.test('la actividad vieja se borra sola', async () => {
    const { crearActividad } = require('../actividad');
    await db.pool.query("INSERT INTO actividad (accion, creado_en) VALUES ('ingreso', now() - interval '400 days')");
    await crearActividad(db.pool, { dias: 365 }).limpiar();
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM actividad WHERE creado_en < now() - interval '365 days'")).rows[0].n, 0);
  });
});
