// Administración de usuarios (solo admin): listar, crear, aprobar o rechazar solicitudes,
// cambiar rol, nombre o correo, bloquear, poner una contraseña nueva y borrar.
// Nunca devuelve hashes. Todo queda en el registro de actividad.

const express = require('express');
const bcrypt = require('bcryptjs');
const { contrasenaDebil, usuarioValido, publico, COSTO_BCRYPT, ROLES } = require('./auth');
const { correoValido } = require('./correo');
const { limitador } = require('./estanteria-routes');

const ahoraSegundo = () => new Date(Math.floor(Date.now() / 1000) * 1000);

module.exports = function usuariosRoutes(app, pool, auth, { actividad, correo } = {}) {
  const { repo, verificarToken, requiereRol } = auth;
  const registrar = actividad?.registrar || (() => Promise.resolve());
  const soloAdmin = [verificarToken, requiereRol('admin'), limitador(60, 10 * 60 * 1000), express.json({ limit: '10kb' })];
  const idValido = (v) => (/^\d{1,10}$/.test(String(v)) && Number(v) <= 2147483647 ? Number(v) : null); // tope de INTEGER
  const nombreLimpio = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 80) : undefined);
  const limpioCorreo = (c) => (typeof c === 'string' ? c.trim().toLowerCase() : c);
  const error500 = (res, que, e) => { console.error(`${que}:`, e.message); res.status(500).json({ error: 'Error del servidor' }); };

  app.get('/api/usuarios', ...soloAdmin, async (req, res) => {
    try { res.json({ usuarios: (await repo.lista()).map(publico) }); }
    catch (e) { error500(res, 'usuarios', e); }
  });

  app.post('/api/usuarios', ...soloAdmin, async (req, res) => {
    const { usuario, nombre, rol, contrasena } = req.body || {};
    const email = req.body?.correo ? limpioCorreo(req.body.correo) : null;
    if (!usuarioValido(usuario)) return res.status(400).json({ error: 'El usuario debe tener de 3 a 60 caracteres, sin espacios', codigo: 'datos' });
    if (!ROLES.includes(rol)) return res.status(400).json({ error: 'Rol no válido', codigo: 'datos' });
    if (email && !correoValido(email)) return res.status(400).json({ error: 'Correo no válido', codigo: 'datos' });
    const debil = contrasenaDebil(contrasena, { usuario, correo: email || '' });
    if (debil) return res.status(400).json({ error: debil, codigo: 'datos' });
    try {
      if (await repo.duenoDeCorreo(usuario)) return res.status(409).json({ error: 'Ya existe un usuario con ese nombre', codigo: 'existe' });
      if (email && (await repo.duenoDeCorreo(email))) return res.status(409).json({ error: 'Ese correo ya está en otra cuenta', codigo: 'correo_existe' });
      const u = await repo.crear({ usuario, nombre: nombreLimpio(nombre), rol, hash: await bcrypt.hash(contrasena, COSTO_BCRYPT) });
      await repo.guardarCuenta(u.id, { estado: 'activo', ...(email ? { correo: email, correo_verificado: false } : {}) });
      registrar(req, 'usuario_creado', { objeto: 'usuario', objetoId: u.id, detalle: { usuario: u.usuario, rol } });
      res.status(201).json({ usuario: publico(await repo.porId(u.id)) });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ya existe un usuario con ese nombre o correo', codigo: 'existe' });
      error500(res, 'crear usuario', e);
    }
  });

  app.patch('/api/usuarios/:id', ...soloAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese usuario' });
    const { nombre, rol, contrasena, estado } = req.body || {};
    const email = req.body?.correo === undefined ? undefined : req.body.correo ? limpioCorreo(req.body.correo) : null;
    if (rol !== undefined && !ROLES.includes(rol)) return res.status(400).json({ error: 'Rol no válido', codigo: 'datos' });
    if (estado !== undefined && !['activo', 'bloqueado'].includes(estado)) return res.status(400).json({ error: 'Estado no válido', codigo: 'datos' });
    if (email && !correoValido(email)) return res.status(400).json({ error: 'Correo no válido', codigo: 'datos' });
    try {
      const actual = await repo.porId(id);
      if (!actual) return res.status(404).json({ error: 'No existe ese usuario' });
      if (contrasena !== undefined) {
        const debil = contrasenaDebil(contrasena, { usuario: actual.usuario, correo: actual.correo || '' });
        if (debil) return res.status(400).json({ error: debil, codigo: 'datos' });
      }
      const propio = String(id) === String(req.user.id);
      if (estado === 'bloqueado' && propio) return res.status(409).json({ error: 'No puedes bloquear tu propia cuenta', codigo: 'propia' });
      // no dejar la app sin administradores activos
      const dejaDeSerAdmin = actual.rol === 'admin' && ((rol && rol !== 'admin') || estado === 'bloqueado');
      if (dejaDeSerAdmin && (await repo.cuantosAdmin()) <= 1) {
        return res.status(409).json({ error: 'Debe quedar al menos un administrador', codigo: 'ultimo_admin' });
      }
      if (email && email !== actual.correo) {
        const otros = [await repo.porCorreo(email), await repo.porNombre(email)];
        if (otros.some((o) => o && String(o.id) !== String(id))) return res.status(409).json({ error: 'Ese correo ya está en otra cuenta', codigo: 'correo_existe' });
      }
      await repo.cambiar(id, {
        nombre: nombreLimpio(nombre),
        rol,
        hash: contrasena !== undefined ? await bcrypt.hash(contrasena, COSTO_BCRYPT) : undefined,
      });
      const cuenta = {};
      if (email !== undefined && email !== actual.correo) { cuenta.correo = email; cuenta.correo_verificado = false; }
      if (estado !== undefined && estado !== actual.estado && actual.estado !== 'pendiente') cuenta.estado = estado;
      // contraseña puesta por el admin o cuenta bloqueada: se cierran sus sesiones abiertas
      if (contrasena !== undefined || cuenta.estado === 'bloqueado') cuenta.sesiones_desde = ahoraSegundo();
      await repo.guardarCuenta(id, cuenta);

      const cambios = [nombre !== undefined && 'nombre', rol !== undefined && 'rol', contrasena !== undefined && 'contrasena', 'correo' in cuenta && 'correo'].filter(Boolean);
      if (cuenta.estado) registrar(req, cuenta.estado === 'bloqueado' ? 'usuario_bloqueado' : 'usuario_desbloqueado', { objeto: 'usuario', objetoId: id, detalle: { usuario: actual.usuario } });
      if (cambios.length) registrar(req, 'usuario_editado', { objeto: 'usuario', objetoId: id, detalle: { usuario: actual.usuario, campos: cambios, ...(rol ? { rol } : {}) } });
      res.json({ usuario: publico(await repo.porId(id)) });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ese correo ya está en otra cuenta', codigo: 'correo_existe' });
      error500(res, 'cambiar usuario', e);
    }
  });

  // ── Solicitudes de cuenta ─────────────────────────────────────────────
  app.post('/api/usuarios/:id/aprobar', ...soloAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    const rol = req.body?.rol ?? 'editor';
    if (!id) return res.status(404).json({ error: 'No existe ese usuario' });
    if (!ROLES.includes(rol)) return res.status(400).json({ error: 'Rol no válido', codigo: 'datos' });
    try {
      const u = await repo.porId(id);
      if (!u || u.estado !== 'pendiente') return res.status(404).json({ error: 'No hay una solicitud pendiente de ese usuario' });
      await repo.cambiar(id, { rol });
      await repo.guardarCuenta(id, { estado: 'activo' });
      registrar(req, 'usuario_aprobado', { objeto: 'usuario', objetoId: id, detalle: { usuario: u.usuario, rol } });
      if (correo?.disponible && u.correo && u.correoVerificado) {
        correo.enviar({
          para: u.correo, asunto: 'Tu cuenta de Mi Biblioteca fue aprobada',
          texto: `Hola ${u.nombre}:\n\nYa puedes entrar a Mi Biblioteca con tu usuario «${u.usuario}» o con este correo.`,
        }).catch((e) => console.error('correo aprobado:', e.message));
      }
      res.json({ usuario: publico(await repo.porId(id)) });
    } catch (e) { error500(res, 'aprobar usuario', e); }
  });

  // Rechazar borra la solicitud: no se guardan datos de quien no va a usar la app
  app.post('/api/usuarios/:id/rechazar', ...soloAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese usuario' });
    try {
      const u = await repo.porId(id);
      if (!u || u.estado !== 'pendiente') return res.status(404).json({ error: 'No hay una solicitud pendiente de ese usuario' });
      await repo.borrar(id);
      registrar(req, 'usuario_rechazado', { objeto: 'usuario', objetoId: id, detalle: { usuario: u.usuario } });
      res.json({ ok: true });
    } catch (e) { error500(res, 'rechazar usuario', e); }
  });

  app.delete('/api/usuarios/:id', ...soloAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese usuario' });
    if (String(id) === String(req.user.id)) return res.status(409).json({ error: 'No puedes borrar tu propia cuenta', codigo: 'propia' });
    try {
      const actual = await repo.porId(id);
      if (!actual) return res.status(404).json({ error: 'No existe ese usuario' });
      if (actual.rol === 'admin' && actual.estado === 'activo' && (await repo.cuantosAdmin()) <= 1) {
        return res.status(409).json({ error: 'Debe quedar al menos un administrador', codigo: 'ultimo_admin' });
      }
      // sus libros quedan en la base (no se borran datos sin una decisión aparte)
      await repo.borrar(id);
      registrar(req, 'usuario_borrado', { objeto: 'usuario', objetoId: id, detalle: { usuario: actual.usuario } });
      res.json({ ok: true });
    } catch (e) {
      if (e.code === '23503') return res.status(409).json({ error: 'Ese usuario tiene libros guardados; bloquéalo en vez de borrarlo', codigo: 'tiene_libros' });
      error500(res, 'borrar usuario', e);
    }
  });
};
