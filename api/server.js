// Mi Biblioteca · servidor completo: API, inicio de sesión y frontend en un solo proceso.
//
//   node server.js            (lee las variables del entorno; ver .env.example)
//
// Al arrancar prepara la base (tablas base si es instalación nueva + migraciones 002 en adelante),
// sirve la app en / y la API en /api. Pensado para correr detrás de Nginx o solo en un puerto.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { leerConfig } = require('./config');
const { crearPool, crearTablasBase, migrar } = require('./db');
const { crearAuth } = require('./auth');
const usuariosRoutes = require('./usuarios-routes');
const librosRoutes = require('./libros-routes');
const estanteriaRoutes = require('./estanteria-routes');
const isbnRoutes = require('./isbn-routes');
const registroRoutes = require('./registro-routes');
const adminRoutes = require('./admin-routes');
const { crearActividad } = require('./actividad');
const { crearCorreo } = require('./correo');
const { crearAjustes } = require('./ajustes');
const { crearFotos } = require('./fotos');

/** Política de contenido de la app. 'unsafe-eval' es obligatorio para OpenCV.js (recorte de fotos). */
function politicaApp(htmlIndex) {
  const hashes = [...htmlIndex.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')} 'unsafe-eval' 'wasm-unsafe-eval'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    "form-action 'self'",
  ].join('; ');
}

function crearApp({ pool, cfg, env = process.env, correo = crearCorreo(env) }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', /^\d+$/.test(String(cfg.trustProxy)) ? Number(cfg.trustProxy) : cfg.trustProxy);

  // ── Encabezados de seguridad para todo ───────────────────────────────
  const forzarHttps = env.FORZAR_HTTPS === '1';
  app.use((req, res, next) => {
    if (forzarHttps && !req.secure) return res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'SAMEORIGIN',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
    });
    if (forzarHttps) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });

  // ── API ──────────────────────────────────────────────────────────────
  const actividad = crearActividad(pool, { dias: Number(env.ACTIVIDAD_DIAS) > 0 ? Number(env.ACTIVIDAD_DIAS) : 365 });
  const ajustes = crearAjustes(pool);
  const auth = crearAuth(pool, cfg, { actividad });
  const fotos = crearFotos(pool, {
    dir: cfg.portadasDir, url: env.PORTADAS_URL || '/portadas',
    topeMb: Number(env.FOTOS_MB_POR_USUARIO) > 0 ? Number(env.FOTOS_MB_POR_USUARIO) : 500,
  });
  app.locals.actividad = actividad;
  app.locals.fotos = fotos;
  app.get('/api/salud', async (req, res) => {
    try { await pool.query('SELECT 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });
  auth.rutas(app);
  registroRoutes(app, pool, { auth, correo, actividad, ajustes, cfg, env });
  usuariosRoutes(app, pool, auth, { actividad, correo });
  adminRoutes(app, pool, { auth, cfg, actividad, ajustes, correo, fotos });
  librosRoutes(app, pool, auth, { actividad, fotos });
  estanteriaRoutes(app, pool, { auth: auth.verificarToken, puedeEditar: auth.puedeEditar, actividad, fotos });
  isbnRoutes(app, { auth: auth.verificarToken });
  app.use('/api', (req, res) => res.status(404).json({ error: 'No existe esa ruta' }));

  // ── Fotos subidas: solo imágenes, sin poder ejecutar nada ────────────
  app.use('/portadas', express.static(cfg.portadasDir, {
    index: false, dotfiles: 'deny', maxAge: '30d',
    setHeaders: (res) => res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox"),
  }));

  // ── Frontend (la app de React compilada con npm run build:app) ───────
  const indexPath = path.join(cfg.frontendDir, 'index.html');
  let index = null;
  let csp = '';
  let version = 0;
  // se vuelve a leer si cambió (después de npm run build:app no hace falta reiniciar)
  const cargarIndex = () => {
    try {
      const m = fs.statSync(indexPath).mtimeMs;
      if (m !== version) { index = fs.readFileSync(indexPath, 'utf8'); csp = politicaApp(index); version = m; }
      return true;
    } catch { return false; }
  };
  app.get(/^\/estanteria(\/.*)?$/, (req, res) => res.redirect(301, '/')); // enlaces viejos
  app.use(express.static(cfg.frontendDir, {
    index: false, dotfiles: 'deny',
    setHeaders: (res, ruta) => {
      if (/[\\/]assets[\\/]/.test(ruta)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));
  app.get('/{*ruta}', (req, res) => {
    if (!cargarIndex()) return res.status(503).type('text').send('Falta compilar la app: cd estanteria && npm run build:app');
    res.set({ 'Content-Security-Policy': csp, 'Cache-Control': 'no-cache' }).type('html').send(index);
  });

  // ── Errores: nunca el detalle interno ────────────────────────────────
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Datos con formato no válido', codigo: 'datos' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'El archivo es demasiado grande', codigo: 'grande' });
    console.error('error:', err.message);
    res.status(500).json({ error: 'Error del servidor' });
  });
  return app;
}

async function iniciar() {
  const cfg = leerConfig();
  const pool = crearPool();
  await crearTablasBase(pool, cfg);
  const aplicadas = await migrar(pool);
  console.log(`Base lista (${aplicadas.length} migraciones revisadas).`);
  const app = crearApp({ pool, cfg });
  // el registro de actividad se recorta solo (ACTIVIDAD_DIAS, 365 por defecto): al arrancar y cada día
  const { actividad, fotos } = app.locals;
  const limpiar = () => { actividad.limpiar(); fotos.limpiar(); };
  limpiar();
  setInterval(limpiar, 24 * 60 * 60 * 1000).unref();
  app.listen(cfg.puerto, () => console.log(`Mi Biblioteca escuchando en el puerto ${cfg.puerto}`));
}

if (require.main === module) {
  iniciar().catch((e) => {
    console.error(`No se pudo arrancar: ${e.message}`);
    process.exit(1);
  });
}

module.exports = { crearApp, politicaApp };
