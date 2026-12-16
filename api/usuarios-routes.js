// Administración de usuarios (solo admin): listar, crear, cambiar rol o nombre,
// poner una contraseña nueva y borrar. Nunca devuelve hashes.

const express = require('express');
const bcrypt = require('bcryptjs');
const { contrasenaValida, usuarioValido, COSTO_BCRYPT, ROLES } = require('./auth');
const { limitador } = require('./estanteria-routes');

module.exports = function usuariosRoutes(app, pool, auth) {
  const { repo, verificarToken, requiereRol } = auth;
  const soloAdmin = [verificarToken, requiereRol('admin'), limitador(60, 10 * 60 * 1000), express.json({ limit: '10kb' })];
  const idValido = (v) => (/^\d{1,10}$/.test(String(v)) ? Number(v) : null);
  const nombreLimpio = (v) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, 80) : undefined);

  app.get('/api/usuarios', ...soloAdmin, async (req, res) => {
    try { res.json({ usuarios: await repo.lista() }); }
    catch (e) { console.error('usuarios:', e.message); res.status(500).json({ error: 'Error del servidor' }); }
  });

  app.post('/api/usuarios', ...soloAdmin, async (req, res) => {
    const { usuario, nombre, rol, contrasena } = req.body || {};
    if (!usuarioValido(usuario)) return res.status(400).json({ error: 'El usuario debe tener de 3 a 60 caracteres, sin espacios', codigo: 'datos' });
    if (!ROLES.includes(rol)) return res.status(400).json({ error: 'Rol no válido', codigo: 'datos' });
    if (!contrasenaValida(contrasena)) return res.status(400).json({ error: 'La contraseña debe tener entre 10 y 200 caracteres', codigo: 'datos' });
    try {
      if (await repo.porLogin(usuario)) return res.status(409).json({ error: 'Ya existe un usuario con ese nombre', codigo: 'existe' });
      const u = await repo.crear({ usuario, nombre: nombreLimpio(nombre), rol, hash: await bcrypt.hash(contrasena, COSTO_BCRYPT) });
      res.status(201).json({ usuario: u });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ya existe un usuario con ese nombre', codigo: 'existe' });
      console.error('crear usuario:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  app.patch('/api/usuarios/:id', ...soloAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese usuario' });
    const { nombre, rol, contrasena } = req.body || {};
    if (rol !== undefined && !ROLES.includes(rol)) return res.status(400).json({ error: 'Rol no válido', codigo: 'datos' });
    if (contrasena !== undefined && !contrasenaValida(contrasena)) {
      return res.status(400).json({ error: 'La contraseña debe tener entre 10 y 200 caracteres', codigo: 'datos' });
    }
    try {
      const actual = await repo.porId(id);
      if (!actual) return res.status(404).json({ error: 'No existe ese usuario' });
      // no dejar la app sin administradores
      if (rol && rol !== 'admin' && actual.rol === 'admin' && (await repo.cuantosAdmin()) <= 1) {
        return res.status(409).json({ error: 'Debe quedar al menos un administrador', codigo: 'ultimo_admin' });
      }
      const u = await repo.cambiar(id, {
        nombre: nombreLimpio(nombre),
        rol,
        hash: contrasena !== undefined ? await bcrypt.hash(contrasena, COSTO_BCRYPT) : undefined,
      });
      res.json({ usuario: u });
    } catch (e) {
      console.error('cambiar usuario:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  app.delete('/api/usuarios/:id', ...soloAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese usuario' });
    if (String(id) === String(req.user.id)) return res.status(409).json({ error: 'No puedes borrar tu propia cuenta', codigo: 'propia' });
    try {
      const actual = await repo.porId(id);
      if (!actual) return res.status(404).json({ error: 'No existe ese usuario' });
      if (actual.rol === 'admin' && (await repo.cuantosAdmin()) <= 1) {
        return res.status(409).json({ error: 'Debe quedar al menos un administrador', codigo: 'ultimo_admin' });
      }
      // sus libros quedan en la base (no se borran datos sin una decisión aparte)
      await repo.borrar(id);
      res.json({ ok: true });
    } catch (e) {
      if (e.code === '23503') return res.status(409).json({ error: 'Ese usuario tiene libros guardados; cámbiale el rol a lector en vez de borrarlo', codigo: 'tiene_libros' });
      console.error('borrar usuario:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });
};
