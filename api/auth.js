// Inicio de sesión: usuarios, contraseñas con bcrypt, token JWT y roles.
// La tabla de usuarios se configura en el .env, así se reusa la que ya tiene el servidor.

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { limitador } = require('./estanteria-routes');


const COSTO_BCRYPT = 12;
const ROLES = ['admin', 'editor', 'lector'];
// Hash de relleno: si el usuario no existe se compara igual, así la respuesta tarda lo mismo
const HASH_RELLENO = bcrypt.hashSync('relleno-para-igualar-tiempos', COSTO_BCRYPT);

function repoUsuarios(pool, cfg) {
  const q = cfg.usuarios.q;
  const nombreSql = q.nombre ? `${q.nombre}::text` : `${q.login}::text`;
  const cols = `${q.id} AS id, ${q.login}::text AS usuario, ${nombreSql} AS nombre, ${q.rol}::text AS rol`;
  const aRol = (v) => Object.keys(cfg.roles).find((k) => cfg.roles[k] === String(v)) || 'lector';
  const deRol = (r) => cfg.roles[r];
  const fila = (r) => (r ? { id: r.id, usuario: r.usuario, nombre: r.nombre || r.usuario, rol: aRol(r.rol) } : null);

  return {
    aRol,
    async porLogin(login) {
      const { rows } = await pool.query(
        `SELECT ${cols}, ${q.hash}::text AS hash FROM ${q.tabla} WHERE lower(${q.login}::text) = lower($1) LIMIT 2`, [login]
      );
      if (rows.length !== 1) return null; // dos cuentas con el mismo login en distinto caso: no se adivina
      return { ...fila(rows[0]), hash: rows[0].hash };
    },
    async porId(id) {
      const { rows } = await pool.query(`SELECT ${cols} FROM ${q.tabla} WHERE ${q.id} = $1`, [id]);
      return fila(rows[0]);
    },
    async hashDe(id) {
      const { rows } = await pool.query(`SELECT ${q.hash}::text AS hash FROM ${q.tabla} WHERE ${q.id} = $1`, [id]);
      return rows[0]?.hash || null;
    },
    async lista() {
      const { rows } = await pool.query(`SELECT ${cols} FROM ${q.tabla} ORDER BY ${q.id}`);
      return rows.map(fila);
    },
    async crear({ usuario, nombre, rol, hash }) {
      const c = [q.login, q.hash, q.rol];
      const v = [usuario, hash, deRol(rol)];
      if (q.nombre) { c.push(q.nombre); v.push(nombre || usuario); }
      const { rows } = await pool.query(
        `INSERT INTO ${q.tabla} (${c.join(', ')}) VALUES (${c.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING ${cols}`, v
      );
      return fila(rows[0]);
    },
    async cambiar(id, { nombre, rol, hash }) {
      const sets = [];
      const v = [];
      if (nombre !== undefined && q.nombre) { v.push(nombre); sets.push(`${q.nombre} = $${v.length}`); }
      if (rol !== undefined) { v.push(deRol(rol)); sets.push(`${q.rol} = $${v.length}`); }
      if (hash !== undefined) { v.push(hash); sets.push(`${q.hash} = $${v.length}`); }
      if (!sets.length) return this.porId(id);
      v.push(id);
      const { rows } = await pool.query(`UPDATE ${q.tabla} SET ${sets.join(', ')} WHERE ${q.id} = $${v.length} RETURNING ${cols}`, v);
      return fila(rows[0]);
    },
    async borrar(id) {
      await pool.query(`DELETE FROM ${q.tabla} WHERE ${q.id} = $1`, [id]);
    },
    async cuantosAdmin() {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${q.tabla} WHERE ${q.rol}::text = $1`, [cfg.roles.admin]);
      return rows[0].n;
    },
  };
}

/** Reglas de contraseña: 10 a 200 caracteres. */
function contrasenaValida(p) {
  return typeof p === 'string' && p.length >= 10 && p.length <= 200;
}

/** Nombre de usuario: 3 a 60 caracteres sin espacios (letras, números, . _ - @ +). */
function usuarioValido(u) {
  return typeof u === 'string' && /^[\p{L}\p{N}._@+-]{3,60}$/u.test(u);
}

/**
 * Cuenta solo los intentos FALLIDOS (una familia detrás del mismo router no se bloquea al entrar bien).
 * bloqueado(clave) devuelve los segundos de espera, o 0.
 */
function contadorFallos(max, ventanaMs) {
  const m = new Map();
  const vivos = (k, ahora) => (m.get(k) || []).filter((t) => ahora - t < ventanaMs);
  return {
    bloqueado(k) {
      const ahora = Date.now();
      const l = vivos(k, ahora);
      if (l.length) m.set(k, l); else m.delete(k);
      return l.length >= max ? Math.ceil((ventanaMs - (ahora - l[0])) / 1000) : 0;
    },
    fallo(k) {
      const ahora = Date.now();
      const l = vivos(k, ahora);
      l.push(ahora);
      m.set(k, l);
      if (m.size > 5000) for (const [c, v] of m) if (!v.some((t) => ahora - t < ventanaMs)) m.delete(c);
    },
  };
}

const esBcrypt = (h) => typeof h === 'string' && /^\$2[aby]\$\d\d\$.{53}$/.test(h);

function crearAuth(pool, cfg) {
  const repo = repoUsuarios(pool, cfg);

  const firmar = (u) => jwt.sign({ sub: String(u.id), rol: u.rol }, cfg.jwtSecreto, { algorithm: 'HS256', expiresIn: cfg.jwtVence });

  /**
   * Exige un token válido. Además busca al usuario en la base en cada pedido:
   * si lo borraron o le cambiaron el rol, eso aplica de inmediato.
   */
  async function verificarToken(req, res, next) {
    const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    if (!m) return res.status(401).json({ error: 'Inicia sesión', codigo: 'sin_sesion' });
    let datos;
    try {
      datos = jwt.verify(m[1], cfg.jwtSecreto, { algorithms: ['HS256'] });
    } catch (e) {
      const vencido = e.name === 'TokenExpiredError';
      return res.status(401).json({ error: vencido ? 'La sesión venció' : 'Sesión no válida', codigo: vencido ? 'vencida' : 'sin_sesion' });
    }
    try {
      const u = await repo.porId(datos.sub ?? datos.id);
      if (!u) return res.status(401).json({ error: 'Sesión no válida', codigo: 'sin_sesion' });
      req.user = u;
      next();
    } catch (e) {
      console.error('verificar sesión:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  }

  const requiereRol = (...roles) => (req, res, next) =>
    roles.includes(req.user?.rol) ? next() : res.status(403).json({ error: 'Tu rol no permite esta acción', codigo: 'sin_permiso' });

  const puedeEditar = (req) => req.user?.rol === 'admin' || req.user?.rol === 'editor';

  function rutas(app) {
    const json = express.json({ limit: '10kb' });
    // Intentos fallidos: por IP 5 por minuto y 30 por hora; por cuenta 10 cada 15 minutos
    const reglas = [
      [contadorFallos(5, 60 * 1000), (req) => `ip:${req.ip}`],
      [contadorFallos(30, 60 * 60 * 1000), (req) => `ip:${req.ip}`],
      [contadorFallos(10, 15 * 60 * 1000), (req, login) => login && `cuenta:${login.toLowerCase()}`],
    ];
    const esperar = (req, login) => Math.max(0, ...reglas.map(([c, k]) => (k(req, login) ? c.bloqueado(k(req, login)) : 0)));
    const fallar = (req, login) => reglas.forEach(([c, k]) => k(req, login) && c.fallo(k(req, login)));
    const demasiados = (res, s) => res.set('Retry-After', String(s)).status(429)
      .json({ error: 'Demasiados intentos; espera un momento antes de volver a intentar', codigo: 'rate_limited' });

    app.post('/api/login', (req, res, next) => {
      const s = esperar(req);
      return s ? demasiados(res, s) : next();
    }, json, async (req, res) => {
      const { usuario, contrasena } = req.body || {};
      if (typeof usuario !== 'string' || typeof contrasena !== 'string' || !usuario.trim() || !contrasena || contrasena.length > 200) {
        return res.status(400).json({ error: 'Escribe tu usuario y tu contraseña', codigo: 'datos' });
      }
      const login = usuario.trim().slice(0, 120);
      const s = esperar(req, login);
      if (s) return demasiados(res, s);
      try {
        const u = await repo.porLogin(login);
        const hash = esBcrypt(u?.hash) ? u.hash : HASH_RELLENO;
        const ok = await bcrypt.compare(contrasena, hash);
        if (u && !esBcrypt(u.hash)) console.warn(`login: el usuario ${u.id} no tiene la contraseña en bcrypt; no puede entrar`);
        if (!u || !ok || hash === HASH_RELLENO) {
          fallar(req, login);
          // mismo mensaje si el usuario no existe o la contraseña está mal
          return res.status(401).json({ error: 'Usuario o contraseña incorrectos', codigo: 'credenciales' });
        }
        // hashes viejos con costo bajo: se rehacen con costo 12, sin que el usuario note nada
        if (bcrypt.getRounds(u.hash) < COSTO_BCRYPT) {
          repo.cambiar(u.id, { hash: await bcrypt.hash(contrasena, COSTO_BCRYPT) }).catch(() => {});
        }
        const { hash: _h, ...publico } = u;
        res.json({ token: firmar(u), usuario: publico });
      } catch (e) {
        console.error('login:', e.message);
        res.status(500).json({ error: 'Error del servidor' });
      }
    });

    app.get('/api/yo', verificarToken, (req, res) => res.json({ usuario: req.user }));

    const limiteCambio = limitador(5, 15 * 60 * 1000);
    app.post('/api/yo/contrasena', verificarToken, limiteCambio, json, async (req, res) => {
      const { actual, nueva } = req.body || {};
      if (!contrasenaValida(nueva)) return res.status(400).json({ error: 'La nueva contraseña debe tener entre 10 y 200 caracteres', codigo: 'datos' });
      try {
        const hash = await repo.hashDe(req.user.id);
        if (!esBcrypt(hash) || typeof actual !== 'string' || !(await bcrypt.compare(actual, hash))) {
          return res.status(400).json({ error: 'La contraseña actual no es correcta', codigo: 'credenciales' });
        }
        await repo.cambiar(req.user.id, { hash: await bcrypt.hash(nueva, COSTO_BCRYPT) });
        res.json({ ok: true });
      } catch (e) {
        console.error('cambiar contraseña:', e.message);
        res.status(500).json({ error: 'Error del servidor' });
      }
    });
  }

  return { repo, verificarToken, requiereRol, puedeEditar, rutas, firmar };
}

module.exports = { crearAuth, repoUsuarios, contrasenaValida, usuarioValido, esBcrypt, COSTO_BCRYPT, ROLES };
