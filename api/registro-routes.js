// Cuentas nuevas y recuperación de contraseña, sin sesión iniciada.
//
//   GET  /api/registro/estado        → { abierto, correo }   (¿se aceptan solicitudes? ¿hay envío de correo?)
//   POST /api/registro               → la persona pide su cuenta; queda «pendiente» hasta que un admin la apruebe
//   POST /api/registro/verificar     → código de 6 dígitos que llegó al correo
//   POST /api/registro/reenviar      → otro código (con límite)
//   POST /api/clave/olvido           → código para crear una contraseña nueva
//   POST /api/clave/restablecer      → código + contraseña nueva; cierra las demás sesiones
//
// Seguridad: las respuestas no dicen si un correo está registrado; los códigos se guardan
// solo como huella (HMAC), vencen en 15 minutos y admiten 5 intentos; todo tiene límites por IP.

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { contrasenaDebil, usuarioValido, ciudadLimpia, COSTO_BCRYPT } = require('./auth');
const { correoValido } = require('./correo');
const { limitador } = require('./estanteria-routes');

const MINUTOS_CODIGO = 15;
const MAX_INTENTOS = 5;
const MAX_PENDIENTES = 30; // más solicitudes sin revisar que esto: se pausa el registro
const MSJ_OLVIDO = 'Si ese correo está registrado, te enviamos un código. Revisa también la carpeta de spam.';
const MSJ_CODIGO = 'El código no es válido o ya venció';

const limpioCorreo = (c) => (typeof c === 'string' ? c.trim().toLowerCase().slice(0, 254) : '');
const nombreLimpio = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 80) : '');

module.exports = function registroRoutes(app, pool, { auth, correo, actividad, ajustes, cfg, env = process.env }) {
  const { repo } = auth;
  const registrar = actividad.registrar;
  const json = express.json({ limit: '10kb' });
  const huella = (id, proposito, codigo) =>
    crypto.createHmac('sha256', cfg.jwtSecreto).update(`codigo:${id}:${proposito}:${codigo}`).digest('hex');

  /** Código nuevo para esa cuenta (anula los anteriores). null si pidió demasiados. */
  async function nuevoCodigo(u, proposito) {
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE creado_en > now() - interval '1 minute')::int AS minuto,
              count(*) FILTER (WHERE creado_en > now() - interval '1 hour')::int AS hora
       FROM codigos_correo WHERE usuario_id = $1 AND proposito = $2`, [u.id, proposito]
    );
    if (rows[0].minuto >= 1 || rows[0].hora >= 5) return null;
    const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await pool.query('UPDATE codigos_correo SET usado_en = now() WHERE usuario_id = $1 AND proposito = $2 AND usado_en IS NULL', [u.id, proposito]);
    await pool.query(
      'INSERT INTO codigos_correo (usuario_id, proposito, huella, vence_en) VALUES ($1, $2, $3, now() + make_interval(mins => $4))',
      [u.id, proposito, huella(u.id, proposito, codigo), MINUTOS_CODIGO]
    );
    return codigo;
  }

  /** Revisa el código vigente; cada fallo suma un intento y el acierto lo gasta (salvo gastar: false). */
  async function comprobarCodigo(u, proposito, codigo, { gastar = true } = {}) {
    if (!u || !/^\d{6}$/.test(String(codigo ?? ''))) return false;
    const cli = await pool.connect();
    try {
      await cli.query('BEGIN');
      const { rows } = await cli.query(
        `SELECT id, huella, intentos FROM codigos_correo
         WHERE usuario_id = $1 AND proposito = $2 AND usado_en IS NULL AND vence_en > now()
         ORDER BY creado_en DESC LIMIT 1 FOR UPDATE`, [u.id, proposito]
      );
      const c = rows[0];
      if (!c || c.intentos >= MAX_INTENTOS) { await cli.query('ROLLBACK'); return false; }
      const ok = crypto.timingSafeEqual(Buffer.from(c.huella, 'hex'), Buffer.from(huella(u.id, proposito, String(codigo)), 'hex'));
      if (!ok || gastar) await cli.query(ok ? 'UPDATE codigos_correo SET usado_en = now() WHERE id = $1' : 'UPDATE codigos_correo SET intentos = intentos + 1 WHERE id = $1', [c.id]);
      await cli.query('COMMIT');
      return ok;
    } catch (e) {
      await cli.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      cli.release();
    }
  }

  async function enviarCodigo(u, proposito, codigo) {
    const verificar = proposito === 'verificar';
    await correo.enviar({
      para: u.correo,
      asunto: verificar ? 'Verifica tu correo en Mi Biblioteca' : 'Código para cambiar tu contraseña de Mi Biblioteca',
      texto: [
        `Hola ${u.nombre || u.usuario}:`, '',
        verificar ? 'Tu código para verificar el correo en Mi Biblioteca es:' : 'Tu código para crear una contraseña nueva en Mi Biblioteca es:',
        '', `    ${codigo}`, '',
        `Vence en ${MINUTOS_CODIGO} minutos. Nadie de Mi Biblioteca te lo va a pedir por teléfono ni por chat.`,
        verificar ? 'Si no pediste una cuenta, ignora este mensaje.' : 'Si no lo pediste, ignora este mensaje: tu contraseña sigue igual.',
      ].join('\n'),
    });
  }

  const enSegundoPlano = (p, que) => p.catch((e) => console.error(`correo (${que}):`, e.message));

  // ── ¿Está abierto el registro? ──────────────────────────────────────
  app.get('/api/registro/estado', async (req, res) => {
    try {
      res.json({ abierto: (await ajustes.leer('registro_abierto', false)) === true, correo: correo.disponible });
    } catch (e) {
      console.error('registro estado:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  // ── Pedir una cuenta ────────────────────────────────────────────────
  const limiteRegistro = limitador(Number(env.REGISTRO_POR_HORA) > 0 ? Number(env.REGISTRO_POR_HORA) : 5, 60 * 60 * 1000); // 5 por hora por IP
  app.post('/api/registro', limiteRegistro, json, async (req, res) => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const respuestaOk = () => res.status(201).json({ ok: true, verificar: correo.disponible });
    // campo trampa: invisible para personas; los robots lo llenan
    if (b.sitio_web) return respuestaOk();
    try {
      if ((await ajustes.leer('registro_abierto', false)) !== true) {
        return res.status(403).json({ error: 'Por ahora no se reciben cuentas nuevas', codigo: 'cerrado' });
      }
      const nombre = nombreLimpio(b.nombre);
      const usuario = typeof b.usuario === 'string' ? b.usuario.trim() : '';
      const email = limpioCorreo(b.correo);
      if (!nombre) return res.status(400).json({ error: 'Escribe tu nombre', codigo: 'datos' });
      if (!usuarioValido(usuario)) return res.status(400).json({ error: 'El usuario debe tener de 3 a 60 caracteres, sin espacios', codigo: 'datos' });
      if (!correoValido(email)) return res.status(400).json({ error: 'Escribe un correo válido', codigo: 'datos' });
      const debil = contrasenaDebil(b.contrasena, { usuario, correo: email });
      if (debil) return res.status(400).json({ error: debil, codigo: 'datos' });
      if (b.acepto !== true) return res.status(400).json({ error: 'Debes autorizar el tratamiento de tus datos para crear la cuenta', codigo: 'datos' });
      if ((await repo.cuantosPendientes()) >= MAX_PENDIENTES) {
        return res.status(503).json({ error: 'Hay muchas solicitudes sin revisar; intenta más tarde', codigo: 'lleno' });
      }
      // un usuario con forma de correo solo puede ser el propio: si no, serviría para suplantar o averiguar correos
      if (usuario.includes('@') && usuario.toLowerCase() !== email) {
        return res.status(400).json({ error: 'Si tu usuario es un correo, debe ser el mismo que escribiste abajo', codigo: 'datos' });
      }
      if (!usuario.includes('@') && (await repo.porNombre(usuario))) return res.status(409).json({ error: 'Ese nombre de usuario ya está en uso', codigo: 'existe' });

      // correo ya usado: misma respuesta que si todo saliera bien (no se revela quién tiene cuenta);
      // a la dueña del correo le llega un aviso
      // (el hash se calcula siempre antes, para que la respuesta tarde lo mismo)
      const hash = await bcrypt.hash(b.contrasena, COSTO_BCRYPT);
      const ya = await repo.duenoDeCorreo(email);
      if (ya) {
        if (correo.disponible) {
          enSegundoPlano(correo.enviar({
            para: email, asunto: 'Alguien intentó crear una cuenta con tu correo',
            texto: `Hola ${ya.nombre}:\n\nAlguien intentó crear una cuenta en Mi Biblioteca con este correo. Ya tienes una cuenta (usuario «${ya.usuario}»).\nSi olvidaste tu contraseña, usa «¿Olvidaste tu contraseña?» al entrar. Si no fuiste tú, ignora este mensaje.`,
          }), 'aviso correo en uso');
        }
        registrar(req, 'registro', { usuario: null, detalle: { correo_en_uso: true } });
        return respuestaOk();
      }

      // usuario y cuenta se crean juntos: nunca existe un usuario sin su estado «pendiente»
      const cli = await pool.connect();
      let u;
      try {
        await cli.query('BEGIN');
        u = await repo.crear({ usuario, nombre, rol: 'lector', hash }, cli);
        await repo.guardarCuenta(u.id, {
          ciudad: ciudadLimpia(b.ciudad) || null,
          correo: email, correo_verificado: false, estado: 'pendiente', acepto_datos_en: new Date(),
        }, cli);
        await cli.query('COMMIT');
      } catch (e) {
        await cli.query('ROLLBACK').catch(() => {});
        if (e.code === '23505') return respuestaOk(); // mismo correo o usuario al mismo tiempo
        throw e;
      } finally {
        cli.release();
      }
      u = { ...u, correo: email };

      if (correo.disponible) {
        const codigo = await nuevoCodigo(u, 'verificar');
        if (codigo) enSegundoPlano(enviarCodigo(u, 'verificar', codigo), 'verificar');
        for (const para of await repo.correosAdmin()) {
          enSegundoPlano(correo.enviar({
            para, asunto: 'Nueva solicitud de cuenta en Mi Biblioteca',
            texto: `${nombre} (usuario «${usuario}») pidió una cuenta.\nApruébala o recházala en la app: Menú → Usuarios.`,
          }), 'aviso admin');
        }
      }
      registrar(req, 'registro', { usuario: u });
      respuestaOk();
    } catch (e) {
      console.error('registro:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  // ── Verificar el correo ─────────────────────────────────────────────
  const limiteCodigos = limitador(20, 15 * 60 * 1000);
  app.post('/api/registro/verificar', limiteCodigos, json, async (req, res) => {
    const email = limpioCorreo(req.body?.correo);
    try {
      const u = correoValido(email) ? await repo.porCorreo(email) : null;
      const ok = !!u && !u.correoVerificado && (await comprobarCodigo(u, 'verificar', req.body?.codigo));
      if (!ok) return res.status(400).json({ error: MSJ_CODIGO, codigo: 'codigo' });
      await repo.guardarCuenta(u.id, { correo_verificado: true });
      registrar(req, 'correo_verificado', { usuario: u });
      res.json({ ok: true, pendiente: u.estado === 'pendiente' });
    } catch (e) {
      console.error('verificar correo:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  app.post('/api/registro/reenviar', limiteCodigos, json, async (req, res) => {
    const email = limpioCorreo(req.body?.correo);
    try {
      if (correo.disponible && correoValido(email)) {
        const u = await repo.porCorreo(email);
        if (u && !u.correoVerificado && u.estado !== 'bloqueado') {
          const codigo = await nuevoCodigo(u, 'verificar');
          if (codigo) { enSegundoPlano(enviarCodigo(u, 'verificar', codigo), 'reenviar'); registrar(req, 'codigo_reenviado', { usuario: u }); }
        }
      }
      res.json({ ok: true, mensaje: MSJ_OLVIDO });
    } catch (e) {
      console.error('reenviar código:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  // ── Olvidé mi contraseña ────────────────────────────────────────────
  const limiteOlvido = limitador(5, 15 * 60 * 1000);
  app.post('/api/clave/olvido', limiteOlvido, json, async (req, res) => {
    if (!correo.disponible) {
      return res.status(503).json({ error: 'La recuperación por correo no está activa; pídele al administrador una contraseña temporal', codigo: 'sin_correo' });
    }
    const email = limpioCorreo(req.body?.correo);
    try {
      if (correoValido(email)) {
        const u = await repo.porCorreo(email);
        if (u && u.estado === 'activo') {
          const codigo = await nuevoCodigo(u, 'restablecer');
          if (codigo) enSegundoPlano(enviarCodigo(u, 'restablecer', codigo), 'restablecer');
          registrar(req, 'clave_olvido', { usuario: u });
        }
      }
      res.json({ ok: true, mensaje: MSJ_OLVIDO });
    } catch (e) {
      console.error('olvido:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  const limiteRestablecer = limitador(10, 15 * 60 * 1000);
  app.post('/api/clave/restablecer', limiteRestablecer, json, async (req, res) => {
    const email = limpioCorreo(req.body?.correo);
    try {
      // Primero lo que no depende de la cuenta; después el código. Así nada dice si el correo existe.
      const debil = contrasenaDebil(req.body?.nueva, { correo: email });
      if (debil) return res.status(400).json({ error: debil, codigo: 'datos' });
      const u = correoValido(email) ? await repo.porCorreo(email) : null;
      if (!u || u.estado !== 'activo' || !(await comprobarCodigo(u, 'restablecer', req.body?.codigo, { gastar: false }))) return res.status(400).json({ error: MSJ_CODIGO, codigo: 'codigo' });
      // que no contenga el usuario: solo se le dice a quien trae el código correcto, y no lo gasta
      const conUsuario = contrasenaDebil(req.body.nueva, { usuario: u.usuario });
      if (conUsuario) return res.status(400).json({ error: conUsuario, codigo: 'datos' });
      if (!(await comprobarCodigo(u, 'restablecer', req.body?.codigo))) return res.status(400).json({ error: MSJ_CODIGO, codigo: 'codigo' });
      await repo.cambiar(u.id, { hash: await bcrypt.hash(req.body.nueva, COSTO_BCRYPT) });
      // el código llegó a ese correo: queda verificado. Las sesiones abiertas se cierran.
      await repo.guardarCuenta(u.id, { correo_verificado: true, sesiones_desde: new Date(Math.floor(Date.now() / 1000) * 1000) });
      registrar(req, 'clave_restablecida', { usuario: u });
      res.json({ ok: true });
    } catch (e) {
      console.error('restablecer:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });
};
