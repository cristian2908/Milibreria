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
  const nombreSql = q.nombre ? `u.${q.nombre}::text` : `u.${q.login}::text`;
  // datos de la cuenta (correo, estado...) en la tabla «cuentas»; sin fila = cuenta antigua activa
  const cols = `u.${q.id} AS id, u.${q.login}::text AS usuario, ${nombreSql} AS nombre, u.${q.rol}::text AS rol,
    c.correo, c.ciudad, COALESCE(c.correo_verificado, false) AS correo_verificado, COALESCE(c.estado, 'activo') AS estado,
    c.creado_en, c.ultimo_acceso, c.sesiones_desde`;
  const desde = `${q.tabla} u LEFT JOIN cuentas c ON c.usuario_id = u.${q.id}`;
  const aRol = (v) => Object.keys(cfg.roles).find((k) => cfg.roles[k] === String(v)) || 'lector';
  const deRol = (r) => cfg.roles[r];
  const fila = (r) => (r ? {
    id: r.id, usuario: r.usuario, nombre: r.nombre || r.usuario, rol: aRol(r.rol),
    correo: r.correo || null, ciudad: r.ciudad || '', correoVerificado: !!r.correo_verificado, estado: r.estado,
    creadoEn: r.creado_en || null, ultimoAcceso: r.ultimo_acceso || null,
    sesionesDesde: r.sesiones_desde ? new Date(r.sesiones_desde).getTime() : null,
  } : null);
  const CAMPOS_CUENTA = ['correo', 'ciudad', 'correo_verificado', 'estado', 'acepto_datos_en', 'ultimo_acceso', 'sesiones_desde'];

  return {
    aRol,
    /** Por nombre de usuario o por correo (sin distinguir mayúsculas). El usuario manda sobre el correo:
     *  nadie puede dejar a otro sin entrar poniendo como correo el usuario ajeno. */
    async porLogin(login) {
      const { rows } = await pool.query(
        `SELECT ${cols}, u.${q.hash}::text AS hash, lower(u.${q.login}::text) = lower($1) AS por_usuario FROM ${desde}
         WHERE lower(u.${q.login}::text) = lower($1) OR lower(c.correo) = lower($1)
         ORDER BY por_usuario DESC LIMIT 2`, [login]
      );
      if (!rows.length || (rows[1] && rows[0].por_usuario === rows[1].por_usuario)) return null; // dos cuentas con el mismo login en distinto caso: no se adivina
      return { ...fila(rows[0]), hash: rows[0].hash };
    },
    async porNombre(login) {
      const { rows } = await pool.query(`SELECT ${cols} FROM ${desde} WHERE lower(u.${q.login}::text) = lower($1) LIMIT 1`, [login]);
      return fila(rows[0]);
    },
    async porCorreo(correo) {
      const { rows } = await pool.query(`SELECT ${cols} FROM ${desde} WHERE lower(c.correo) = lower($1) LIMIT 1`, [correo]);
      return fila(rows[0]);
    },
    /** ¿De quién es este correo? También cuenta si es el nombre de usuario de alguien. */
    async duenoDeCorreo(correo) {
      return (await this.porCorreo(correo)) || (await this.porNombre(correo));
    },
    async porId(id, db = pool) {
      const { rows } = await db.query(`SELECT ${cols} FROM ${desde} WHERE u.${q.id} = $1`, [id]);
      return fila(rows[0]);
    },
    async hashDe(id) {
      const { rows } = await pool.query(`SELECT ${q.hash}::text AS hash FROM ${q.tabla} WHERE ${q.id} = $1`, [id]);
      return rows[0]?.hash || null;
    },
    async lista() {
      const { rows } = await pool.query(
        `SELECT ${cols}, (SELECT count(*) FROM libros l WHERE l.usuario_id = u.${q.id} AND NOT l.deseo)::int AS libros
         FROM ${desde} ORDER BY (COALESCE(c.estado, 'activo') = 'pendiente') DESC, u.${q.id}`
      );
      return rows.map((r) => ({ ...fila(r), libros: r.libros }));
    },
    /** db: un cliente dentro de una transacción (el registro crea usuario y cuenta juntos). */
    async crear({ usuario, nombre, rol, hash }, db = pool) {
      const c = [q.login, q.hash, q.rol];
      const v = [usuario, hash, deRol(rol)];
      if (q.nombre) { c.push(q.nombre); v.push(nombre || usuario); }
      const { rows } = await db.query(
        `INSERT INTO ${q.tabla} (${c.join(', ')}) VALUES (${c.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING ${q.id} AS id`, v
      );
      return this.porId(rows[0].id, db);
    },
    async cambiar(id, { nombre, rol, hash }) {
      const sets = [];
      const v = [];
      if (nombre !== undefined && q.nombre) { v.push(nombre); sets.push(`${q.nombre} = $${v.length}`); }
      if (rol !== undefined) { v.push(deRol(rol)); sets.push(`${q.rol} = $${v.length}`); }
      if (hash !== undefined) { v.push(hash); sets.push(`${q.hash} = $${v.length}`); }
      if (sets.length) {
        v.push(id);
        await pool.query(`UPDATE ${q.tabla} SET ${sets.join(', ')} WHERE ${q.id} = $${v.length}`, v);
      }
      return this.porId(id);
    },
    /** Crea o actualiza la fila de «cuentas» con los campos dados (solo los de la lista). */
    async guardarCuenta(id, campos, db = pool) {
      const ks = Object.keys(campos).filter((k) => CAMPOS_CUENTA.includes(k));
      if (!ks.length) return;
      const vals = ks.map((k) => campos[k]);
      await db.query(
        `INSERT INTO cuentas (usuario_id, ${ks.join(', ')}) VALUES ($1, ${ks.map((_, i) => `$${i + 2}`).join(', ')})
         ON CONFLICT (usuario_id) DO UPDATE SET ${ks.map((k) => `${k} = EXCLUDED.${k}`).join(', ')}`,
        [id, ...vals]
      );
    },
    async borrar(id) {
      await pool.query(`DELETE FROM ${q.tabla} WHERE ${q.id} = $1`, [id]);
      await pool.query('DELETE FROM cuentas WHERE usuario_id = $1', [id]);
      await pool.query('DELETE FROM codigos_correo WHERE usuario_id = $1', [id]);
    },
    async cuantosAdmin() {
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM ${desde} WHERE u.${q.rol}::text = $1 AND COALESCE(c.estado, 'activo') = 'activo'`, [cfg.roles.admin]
      );
      return rows[0].n;
    },
    async cuantosPendientes() {
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM cuentas WHERE estado = 'pendiente'");
      return rows[0].n;
    },
    /** Correos verificados de los administradores activos (para avisos). */
    async correosAdmin() {
      const { rows } = await pool.query(
        `SELECT c.correo FROM ${desde} WHERE u.${q.rol}::text = $1 AND c.estado = 'activo' AND c.correo_verificado AND c.correo IS NOT NULL`,
        [cfg.roles.admin]
      );
      return rows.map((r) => r.correo);
    },
  };
}

/** Ciudad escrita a mano: sin caracteres de control ni < >, una sola línea y hasta 80 letras. */
function ciudadLimpia(v) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

/** Lo que el navegador puede ver de un usuario (sin datos internos de la sesión). */
function publico(u) {
  if (!u) return null;
  const { hash, sesionesDesde, ...resto } = u;
  return resto;
}

/** Reglas de contraseña: 10 a 200 caracteres. */
function contrasenaValida(p) {
  return typeof p === 'string' && p.length >= 10 && p.length <= 200;
}

// Contraseñas que se adivinan primero (además se rechaza la que contiene el usuario o el correo)
const COMUNES = new Set(['1234567890', '0123456789', '12345678910', 'contraseña', 'contrasena', 'contraseña1', 'contrasena123',
  'password', 'password1', 'password12', 'password123', 'qwertyuiop', 'qwerty1234', 'asdfghjkl1', 'iloveyou12', 'teamo12345',
  'abcdefghij', 'abc1234567', '1q2w3e4r5t', 'zxcvbnm123', 'colombia123', 'medellin123', 'biblioteca', 'milibreria',
  'mibiblioteca', 'libros1234', 'aaaaaaaaaa', '1111111111', '0000000000', '9876543210']);

/** Motivo por el que una contraseña es débil, o null si sirve. */
function contrasenaDebil(p, { usuario = '', correo = '' } = {}) {
  if (!contrasenaValida(p)) return 'La contraseña debe tener entre 10 y 200 caracteres';
  const m = p.toLowerCase();
  if (COMUNES.has(m) || /^(.)\1+$/.test(p) || /^\d+$/.test(p)) return 'Esa contraseña es muy fácil de adivinar';
  const u = String(usuario).toLowerCase(), c = String(correo).toLowerCase().split('@')[0];
  if ((u.length >= 3 && m.includes(u)) || (c.length >= 3 && m.includes(c))) return 'La contraseña no puede contener tu usuario ni tu correo';
  return null;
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
      return () => { // deshace este intento (resultó correcto)
        const actual = m.get(k) || [], i = actual.indexOf(ahora);
        if (i >= 0) m.set(k, actual.filter((_, j) => j !== i));
      };
    },
  };
}

const esBcrypt = (h) => typeof h === 'string' && /^\$2[aby]\$\d\d\$.{53}$/.test(h);

function crearAuth(pool, cfg, { actividad } = {}) {
  const repo = repoUsuarios(pool, cfg);
  const registrar = actividad?.registrar || (() => Promise.resolve());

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
      // cuenta bloqueada o aún sin aprobar: fuera de inmediato
      if (u.estado !== 'activo') return res.status(401).json({ error: 'Tu cuenta no está activa', codigo: 'cuenta_inactiva' });
      // cambio o restablecimiento de contraseña: las sesiones anteriores dejan de valer
      if (u.sesionesDesde && (datos.iat || 0) < Math.floor(u.sesionesDesde / 1000)) {
        return res.status(401).json({ error: 'La sesión venció', codigo: 'vencida' });
      }
      req.user = publico(u);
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
    // El intento se anota ANTES de comparar (si no, muchos a la vez pasan el límite); si era correcto, se borra.
    const anotar = (req, login) => {
      const deshacer = reglas.map(([c, k]) => c.fallo(k(req, login)));
      return () => deshacer.forEach((f) => f());
    };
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
      const noContar = anotar(req, login);
      try {
        const u = await repo.porLogin(login);
        const hash = esBcrypt(u?.hash) ? u.hash : HASH_RELLENO;
        const ok = await bcrypt.compare(contrasena, hash);
        if (u && !esBcrypt(u.hash)) console.warn(`login: el usuario ${u.id} no tiene la contraseña en bcrypt; no puede entrar`);
        if (!u || !ok || hash === HASH_RELLENO) {
          // del intento solo se anota a quién (si existe): lo escrito puede ser una contraseña
          registrar(req, 'ingreso_fallido', { usuario: u || null, detalle: { cuenta_existe: !!u } });
          // mismo mensaje si el usuario no existe o la contraseña está mal
          return res.status(401).json({ error: 'Usuario o contraseña incorrectos', codigo: 'credenciales' });
        }
        noContar();
        // la contraseña es correcta: recién ahora se dice si la cuenta espera aprobación
        if (u.estado === 'pendiente') {
          registrar(req, 'ingreso_pendiente', { usuario: u });
          return res.status(403).json({ error: 'Tu cuenta espera la aprobación del administrador', codigo: 'pendiente' });
        }
        if (u.estado !== 'activo') {
          registrar(req, 'ingreso_fallido', { usuario: u, detalle: { estado: u.estado } });
          return res.status(403).json({ error: 'Tu cuenta no está activa. Escríbele al administrador', codigo: 'inactiva' });
        }
        // hashes viejos con costo bajo: se rehacen con costo 12, sin que el usuario note nada
        if (bcrypt.getRounds(u.hash) < COSTO_BCRYPT) {
          repo.cambiar(u.id, { hash: await bcrypt.hash(contrasena, COSTO_BCRYPT) }).catch(() => {});
        }
        repo.guardarCuenta(u.id, { ultimo_acceso: new Date() }).catch(() => {});
        registrar(req, 'ingreso', { usuario: u });
        res.json({ token: firmar(u), usuario: publico(u) });
      } catch (e) {
        noContar();
        console.error('login:', e.message);
        res.status(500).json({ error: 'Error del servidor' });
      }
    });

    app.get('/api/yo', verificarToken, (req, res) => {
      actividad?.aperturaApp(req);
      res.json({ usuario: req.user });
    });

    // Datos propios: por ahora solo la ciudad (opcional; vacía la borra)
    app.put('/api/yo', verificarToken, limitador(30, 15 * 60 * 1000), json, async (req, res) => {
      if (typeof req.body?.ciudad !== 'string') return res.status(400).json({ error: 'Escribe tu ciudad', codigo: 'datos' });
      try {
        await repo.guardarCuenta(req.user.id, { ciudad: ciudadLimpia(req.body.ciudad) || null });
        registrar(req, 'perfil_editado', { detalle: { campos: ['ciudad'] } }); // sin anotar cuál es
        res.json({ usuario: publico(await repo.porId(req.user.id)) });
      } catch (e) {
        console.error('guardar perfil:', e.message);
        res.status(500).json({ error: 'Error del servidor' });
      }
    });

    const limiteCambio = limitador(5, 15 * 60 * 1000);
    app.post('/api/yo/contrasena', verificarToken, limiteCambio, json, async (req, res) => {
      const { actual, nueva } = req.body || {};
      const debil = contrasenaDebil(nueva, { usuario: req.user.usuario, correo: req.user.correo || '' });
      if (debil) return res.status(400).json({ error: debil, codigo: 'datos' });
      try {
        const hash = await repo.hashDe(req.user.id);
        if (!esBcrypt(hash) || typeof actual !== 'string' || !(await bcrypt.compare(actual, hash))) {
          return res.status(400).json({ error: 'La contraseña actual no es correcta', codigo: 'credenciales' });
        }
        await repo.cambiar(req.user.id, { hash: await bcrypt.hash(nueva, COSTO_BCRYPT) });
        // las otras sesiones abiertas (otro celular, otro navegador) se cierran; esta sigue con un token nuevo
        await repo.guardarCuenta(req.user.id, { sesiones_desde: new Date(Math.floor(Date.now() / 1000) * 1000) });
        registrar(req, 'clave_cambiada');
        res.json({ ok: true, token: firmar(req.user) });
      } catch (e) {
        console.error('cambiar contraseña:', e.message);
        res.status(500).json({ error: 'Error del servidor' });
      }
    });
  }

  return { repo, verificarToken, requiereRol, puedeEditar, rutas, firmar };
}

module.exports = { crearAuth, repoUsuarios, contrasenaValida, contrasenaDebil, usuarioValido, esBcrypt, publico, ciudadLimpia, COSTO_BCRYPT, ROLES };
