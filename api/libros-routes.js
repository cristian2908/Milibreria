// Libros de cada usuario: ver, editar y borrar solo los propios.
// (Crear libro, subir fotos y leerlas con IA están en estanteria-routes.js.)

const express = require('express');
const { limpiarLibro, limitador } = require('./estanteria-routes');

const sinDueno = ({ usuario_id, ...libro }) => libro;

module.exports = function librosRoutes(app, pool, auth, { actividad, fotos } = {}) {
  const { verificarToken, puedeEditar } = auth;
  const registrar = actividad?.registrar || (() => Promise.resolve());
  const idValido = (v) => (/^\d{1,10}$/.test(String(v)) && Number(v) <= 2147483647 ? Number(v) : null); // tope de INTEGER
  const soloEditores = (req, res, next) =>
    puedeEditar(req) ? next() : res.status(403).json({ error: 'Tu rol solo permite ver', codigo: 'sin_permiso' });
  const limiteEditar = limitador(300, 10 * 60 * 1000);

  app.get('/api/libros', verificarToken, async (req, res) => {
    try {
      const { rows } = await pool.query(
        'SELECT * FROM libros WHERE usuario_id = $1 ORDER BY orden_estante NULLS LAST, id', [req.user.id]
      );
      res.json(rows.map(sinDueno));
    } catch (e) {
      console.error('listar libros:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  app.get('/api/libros/:id', verificarToken, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese libro' });
    try {
      const { rows } = await pool.query('SELECT * FROM libros WHERE id = $1 AND usuario_id = $2', [id, req.user.id]);
      if (!rows[0]) return res.status(404).json({ error: 'No existe ese libro' });
      res.json(sinDueno(rows[0]));
    } catch (e) {
      console.error('ver libro:', e.message);
      res.status(500).json({ error: 'Error del servidor' });
    }
  });

  // Orden manual del estante: { ids: [...] } con los libros propios de izquierda a derecha.
  // Lo que no es del usuario se ignora; un libro suyo que falte en la lista (agregado en otro
  // equipo mientras tanto) queda al final. Va antes de /:id para que «orden» no se tome por un id.
  app.put('/api/libros/orden', verificarToken, soloEditores, limiteEditar, express.json({ limit: '200kb' }), async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(idValido) : [];
    if (!ids.length || ids.length > 10000 || ids.includes(null) || new Set(ids).size !== ids.length) {
      return res.status(400).json({ error: 'El orden no es válido', codigo: 'datos' });
    }
    try {
      const { rowCount } = await pool.query(
        `UPDATE libros l SET orden_estante = n.pos
         FROM (SELECT b.id, o.pos::int AS pos FROM libros b
               LEFT JOIN unnest($1::int[]) WITH ORDINALITY AS o(id, pos) ON o.id = b.id
               WHERE b.usuario_id = $2 AND NOT b.deseo) n
         WHERE l.id = n.id AND l.orden_estante IS DISTINCT FROM n.pos`, [ids, req.user.id]
      );
      if (rowCount) registrar(req, 'estante_ordenado', { detalle: { movidos: rowCount } });
      res.json({ ok: true });
    } catch (e) {
      console.error('ordenar libros:', e.message);
      res.status(500).json({ error: 'No se pudo guardar el orden' });
    }
  });

  // Edición parcial: solo los campos que llegan y son válidos. Libros ajenos responden 404
  // (igual que si no existieran, para no revelar qué ids hay).
  app.put('/api/libros/:id', verificarToken, soloEditores, limiteEditar, express.json({ limit: '1mb' }), async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese libro' });
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const v = limpiarLibro(b, { parcial: true });
    if ('titulo' in b && !v.titulo) return res.status(400).json({ error: 'El título no puede quedar vacío', codigo: 'datos' });
    const cols = Object.keys(v);
    const vals = cols.map((c) => v[c]);
    const sets = cols.map((c, i) => `${c} = $${i + 1}`);
    if (v.estado_lectura) {
      // fecha de lectura: se pone al marcar leído (si no tenía) y se quita si deja de estarlo
      sets.push(v.estado_lectura === 'leido' ? 'leido_en = COALESCE(leido_en, CURRENT_DATE)' : 'leido_en = NULL');
    }
    // al pasar de la lista de deseos a la estantería (o al revés) el libro entra al final
    if ('deseo' in v && !('orden_estante' in v)) sets.push(`orden_estante = CASE WHEN deseo = $${cols.indexOf('deseo') + 1} THEN orden_estante ELSE NULL END`);
    if (!sets.length) return res.status(400).json({ error: 'No hay cambios válidos', codigo: 'datos' });
    vals.push(id, req.user.id);
    try {
      const { rows } = await pool.query(
        `UPDATE libros SET ${sets.join(', ')} WHERE id = $${vals.length - 1} AND usuario_id = $${vals.length} RETURNING *`, vals
      );
      if (!rows[0]) return res.status(404).json({ error: 'No existe ese libro' });
      registrar(req, 'libro_editado', { objeto: 'libro', objetoId: id, detalle: { titulo: rows[0].titulo, campos: cols } });
      res.json(sinDueno(rows[0]));
    } catch (e) {
      console.error('editar libro:', e.message);
      res.status(500).json({ error: 'No se pudo guardar el cambio' });
    }
  });

  app.delete('/api/libros/:id', verificarToken, soloEditores, limiteEditar, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese libro' });
    try {
      const { rows } = await pool.query('DELETE FROM libros WHERE id = $1 AND usuario_id = $2 RETURNING *', [id, req.user.id]);
      if (!rows[0]) return res.status(404).json({ error: 'No existe ese libro' });
      await fotos?.borrarDeLibro(rows[0]);
      registrar(req, 'libro_borrado', { objeto: 'libro', objetoId: id, detalle: { titulo: rows[0].titulo } });
      res.json({ ok: true });
    } catch (e) {
      console.error('borrar libro:', e.message);
      res.status(500).json({ error: 'No se pudo borrar el libro' });
    }
  });
};
