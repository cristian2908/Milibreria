// Panel del administrador: maestro de libros de todos los usuarios, exportación,
// registro de actividad, estadísticas de uso y ajustes. Todo exige rol admin
// (revisado contra la base en cada pedido) y queda en el registro de actividad.
//
//   GET    /api/admin/libros?q=&usuario=&pagina=&por=&orden=   → { libros, total, pagina, por }
//   PUT    /api/admin/libros/:id                                → edita cualquier libro (o lo pasa a otro usuario)
//   DELETE /api/admin/libros/:id
//   GET    /api/admin/exportar?formato=csv|json&usuario=        → archivo para descargar
//   GET    /api/admin/actividad?usuario=&accion=&desde=&hasta=&pagina=&por=
//   GET    /api/admin/actividad/exportar                        → CSV
//   GET    /api/admin/uso                                       → cifras para el tablero
//   GET    /api/admin/ajustes   PUT /api/admin/ajustes          → { registro_abierto }

const express = require('express');
const { limpiarLibro, limitador } = require('./estanteria-routes');
const { ACCIONES } = require('./actividad');
const { publico } = require('./auth');

const ORDENES = {
  titulo: 'lower(l.titulo), l.id', autor: 'lower(l.autor), l.id', usuario: 'dueno, lower(l.titulo)',
  reciente: 'l.id DESC', estado: 'l.estado_lectura, lower(l.titulo)',
};
const COLS_CSV = [
  ['id', 'ID'], ['dueno', 'Usuario'], ['titulo', 'Título'], ['autor', 'Autor'], ['editorial', 'Editorial'],
  ['isbn', 'ISBN'], ['paginas', 'Páginas'], ['formato', 'Formato'], ['estado_lectura', 'Estado de lectura'],
  ['deseo', 'En lista de deseos'], ['quien', 'Recomendado por'], ['leido_en', 'Leído el'], ['categorias', 'Categorías'], ['descripcion', 'Descripción'], ['nota_resumen', 'Nota'],
  ['fecha', 'Agregado el'],
];

/** Celda de CSV: entre comillas, y sin que Excel la tome por fórmula (=, +, -, @ al inicio). */
function celdaCsv(v) {
  if (v === null || v === undefined) return '';
  let t = v instanceof Date ? horaBogota(v) : Array.isArray(v) ? v.join(' | ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}
/** CSV con punto y coma (Excel en español lo abre en columnas) y BOM para las tildes. */
function csv(cabeceras, filas) {
  return '\uFEFF' + [cabeceras.map(celdaCsv).join(';'), ...filas.map((f) => f.map(celdaCsv).join(';'))].join('\r\n') + '\r\n';
}
// Fechas en hora de Colombia (el servidor puede estar en UTC).
const ZONA = 'America/Bogota';
const formatoHora = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function horaBogota(d) { return formatoHora.format(d); } // «2026-12-16 22:20:08»
const hoy = () => horaBogota(new Date()).slice(0, 10);
// Una columna DATE llega como medianoche local: se toman sus partes locales, sin cambiar de zona.
const dia = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : d);
const fechaValida = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const entero = (v, min, max, def) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : def; };
const sinComodines = (t) => t.replace(/[\\%_]/g, (c) => `\\${c}`);

module.exports = function adminRoutes(app, pool, { auth, cfg, actividad, ajustes, correo, fotos }) {
  const { repo, verificarToken, requiereRol } = auth;
  const registrar = actividad.registrar;
  const q = cfg.usuarios.q;
  const soloAdmin = [verificarToken, requiereRol('admin'), limitador(300, 10 * 60 * 1000)];
  const conJson = express.json({ limit: '1mb' });
  const idValido = (v) => (/^\d{1,10}$/.test(String(v)) && Number(v) <= 2147483647 ? Number(v) : null); // tope de INTEGER
  const error500 = (res, que, e) => { console.error(`${que}:`, e.message); res.status(500).json({ error: 'Error del servidor' }); };
  const conDueno = `FROM libros l LEFT JOIN ${q.tabla} u ON u.${q.id} = l.usuario_id`;
  const dueno = `COALESCE(u.${q.login}::text, '(cuenta borrada)') AS dueno`;

  /** Filtros comunes del maestro y de la exportación. */
  function filtrosLibros(query) {
    const w = [], v = [];
    const texto = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '';
    if (texto) {
      v.push(`%${sinComodines(texto)}%`);
      w.push(`(l.titulo ILIKE $${v.length} OR l.autor ILIKE $${v.length} OR l.editorial ILIKE $${v.length} OR l.isbn ILIKE $${v.length})`);
    }
    const usuario = idValido(query.usuario);
    if (usuario) { v.push(usuario); w.push(`l.usuario_id = $${v.length}`); }
    return { where: w.length ? `WHERE ${w.join(' AND ')}` : '', v };
  }

  // ── Maestro de libros ──────────────────────────────────────────────
  app.get('/api/admin/libros', ...soloAdmin, async (req, res) => {
    const { where, v } = filtrosLibros(req.query);
    const por = entero(req.query.por, 1, 100, 50);
    const pagina = entero(req.query.pagina, 1, 100000, 1);
    const orden = ORDENES[req.query.orden] || ORDENES.titulo;
    try {
      const { rows } = await pool.query(
        `SELECT l.*, ${dueno}, count(*) OVER () AS total ${conDueno} ${where}
         ORDER BY ${orden} LIMIT ${por} OFFSET ${(pagina - 1) * por}`, v
      );
      const total = rows[0] ? Number(rows[0].total) : 0;
      res.json({ libros: rows.map(({ total: _t, ...l }) => l), total, pagina, por });
    } catch (e) { error500(res, 'maestro libros', e); }
  });

  app.put('/api/admin/libros/:id', ...soloAdmin, conJson, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese libro' });
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const v = limpiarLibro(b, { parcial: true });
    if ('titulo' in b && !v.titulo) return res.status(400).json({ error: 'El título no puede quedar vacío', codigo: 'datos' });
    try {
      // pasar el libro a otro usuario (que exista)
      if (b.usuario_id !== undefined) {
        const otro = idValido(b.usuario_id);
        if (!otro || !(await repo.porId(otro))) return res.status(400).json({ error: 'Ese usuario no existe', codigo: 'datos' });
        v.usuario_id = otro;
      }
      const cols = Object.keys(v);
      const vals = cols.map((c) => v[c]);
      const sets = cols.map((c, i) => `${c} = $${i + 1}`);
      if (v.estado_lectura) sets.push(v.estado_lectura === 'leido' ? 'leido_en = COALESCE(leido_en, CURRENT_DATE)' : 'leido_en = NULL');
      if (!sets.length) return res.status(400).json({ error: 'No hay cambios válidos', codigo: 'datos' });
      vals.push(id);
      const { rows } = await pool.query(`UPDATE libros SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING id, titulo, usuario_id`, vals);
      if (!rows[0]) return res.status(404).json({ error: 'No existe ese libro' });
      registrar(req, 'admin_libro_editado', { objeto: 'libro', objetoId: id, detalle: { titulo: rows[0].titulo, dueno_id: rows[0].usuario_id, campos: cols } });
      const { rows: [libro] } = await pool.query(`SELECT l.*, ${dueno} ${conDueno} WHERE l.id = $1`, [id]);
      res.json(libro);
    } catch (e) { error500(res, 'maestro editar', e); }
  });

  app.delete('/api/admin/libros/:id', ...soloAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(404).json({ error: 'No existe ese libro' });
    try {
      const { rows } = await pool.query('DELETE FROM libros WHERE id = $1 RETURNING *', [id]);
      if (!rows[0]) return res.status(404).json({ error: 'No existe ese libro' });
      await fotos?.borrarDeLibro(rows[0]);
      registrar(req, 'admin_libro_borrado', { objeto: 'libro', objetoId: id, detalle: { titulo: rows[0].titulo, dueno_id: rows[0].usuario_id } });
      res.json({ ok: true });
    } catch (e) { error500(res, 'maestro borrar', e); }
  });

  // ── Exportar (desde la base del servidor) ──────────────────────────
  const limiteExportar = limitador(20, 60 * 60 * 1000);
  app.get('/api/admin/exportar', ...soloAdmin, limiteExportar, async (req, res) => {
    const formato = req.query.formato === 'json' ? 'json' : 'csv';
    const { where, v } = filtrosLibros(req.query);
    try {
      const { rows } = await pool.query(`SELECT l.*, ${dueno} ${conDueno} ${where} ORDER BY dueno, lower(l.titulo) LIMIT 100000`, v);
      registrar(req, 'exportar_libros', { detalle: { formato, filas: rows.length } });
      if (formato === 'json') {
        const usuarios = (await repo.lista()).map((u) => publico(u));
        res.set('Content-Disposition', `attachment; filename="mi-biblioteca-${hoy()}.json"`);
        return res.type('application/json').send(JSON.stringify({
          app: 'Mi Biblioteca', formato: 1, exportado_en: new Date().toISOString(),
          // sin contraseñas ni datos de sesión
          usuarios, libros: rows,
        }, null, 2));
      }
      res.set('Content-Disposition', `attachment; filename="mi-biblioteca-libros-${hoy()}.csv"`);
      res.type('text/csv; charset=utf-8').send(csv(COLS_CSV.map(([, t]) => t), rows.map((r) => COLS_CSV.map(([c]) => (c === 'leido_en' ? dia(r[c]) : c === 'deseo' ? (r[c] ? 'Sí' : 'No') : r[c])))));
    } catch (e) { error500(res, 'exportar', e); }
  });

  // ── Registro de actividad ──────────────────────────────────────────
  function filtrosActividad(query) {
    const w = [], v = [];
    const usuario = idValido(query.usuario);
    if (usuario) { v.push(usuario); w.push(`usuario_id = $${v.length}`); }
    if (typeof query.accion === 'string' && ACCIONES.has(query.accion)) { v.push(query.accion); w.push(`accion = $${v.length}`); }
    const desde = fechaValida(query.desde), hasta = fechaValida(query.hasta);
    // los días se cuentan en hora de Colombia
    if (desde) { v.push(desde); w.push(`creado_en >= ($${v.length}::date)::timestamp AT TIME ZONE '${ZONA}'`); }
    if (hasta) { v.push(hasta); w.push(`creado_en < ($${v.length}::date + 1)::timestamp AT TIME ZONE '${ZONA}'`); }
    return { where: w.length ? `WHERE ${w.join(' AND ')}` : '', v };
  }

  app.get('/api/admin/actividad', ...soloAdmin, async (req, res) => {
    const { where, v } = filtrosActividad(req.query);
    const por = entero(req.query.por, 1, 200, 50);
    const pagina = entero(req.query.pagina, 1, 100000, 1);
    try {
      const { rows } = await pool.query(
        `SELECT id, creado_en, usuario_id, usuario, accion, objeto, objeto_id, detalle, ip, count(*) OVER () AS total
         FROM actividad ${where} ORDER BY creado_en DESC, id DESC LIMIT ${por} OFFSET ${(pagina - 1) * por}`, v
      );
      const total = rows[0] ? Number(rows[0].total) : 0;
      res.json({ actividad: rows.map(({ total: _t, ...a }) => a), total, pagina, por, acciones: [...ACCIONES] });
    } catch (e) { error500(res, 'actividad', e); }
  });

  app.get('/api/admin/actividad/exportar', ...soloAdmin, limiteExportar, async (req, res) => {
    const { where, v } = filtrosActividad(req.query);
    try {
      const { rows } = await pool.query(
        `SELECT creado_en, usuario, accion, objeto, objeto_id, detalle, ip, agente FROM actividad ${where}
         ORDER BY creado_en DESC LIMIT 50000`, v
      );
      registrar(req, 'exportar_actividad', { detalle: { filas: rows.length } });
      res.set('Content-Disposition', `attachment; filename="mi-biblioteca-actividad-${hoy()}.csv"`);
      res.type('text/csv; charset=utf-8').send(csv(
        ['Fecha y hora (Colombia)', 'Usuario', 'Acción', 'Objeto', 'ID', 'Detalle', 'IP', 'Navegador'],
        rows.map((r) => [horaBogota(r.creado_en), r.usuario, r.accion, r.objeto, r.objeto_id, r.detalle, r.ip, r.agente]),
      ));
    } catch (e) { error500(res, 'exportar actividad', e); }
  });

  // ── Uso de la app ──────────────────────────────────────────────────
  app.get('/api/admin/uso', ...soloAdmin, async (req, res) => {
    try {
      const [usuarios, activos, libros, porUsuario, porDia, acciones] = await Promise.all([
        pool.query(`SELECT count(*)::int AS total,
                      count(*) FILTER (WHERE COALESCE(c.estado, 'activo') = 'pendiente')::int AS pendientes,
                      count(*) FILTER (WHERE c.estado = 'bloqueado')::int AS bloqueados
                    FROM ${q.tabla} u LEFT JOIN cuentas c ON c.usuario_id = u.${q.id}`),
        pool.query(`SELECT count(DISTINCT usuario_id) FILTER (WHERE creado_en > now() - interval '7 days')::int AS d7,
                      count(DISTINCT usuario_id)::int AS d30,
                      count(*) FILTER (WHERE accion = 'ingreso_fallido' AND creado_en > now() - interval '7 days')::int AS fallidos7
                    FROM actividad WHERE creado_en > now() - interval '30 days'
                      AND accion IN ('ingreso', 'abrir_app', 'ingreso_fallido')`),
        pool.query(`SELECT count(*)::int AS total,
                      count(*) FILTER (WHERE estado_lectura = 'leido')::int AS leidos,
                      count(*) FILTER (WHERE fecha > now() - interval '30 days')::int AS nuevos30 FROM libros WHERE NOT deseo`),
        pool.query(`SELECT ${dueno}, count(*)::int AS n ${conDueno} WHERE NOT l.deseo GROUP BY 1 ORDER BY n DESC LIMIT 10`),
        pool.query(`SELECT to_char(d, 'YYYY-MM-DD') AS dia,
                      count(DISTINCT a.usuario_id) FILTER (WHERE a.accion IN ('ingreso', 'abrir_app'))::int AS usuarios,
                      count(a.id) FILTER (WHERE a.accion = 'libro_creado')::int AS libros,
                      count(a.id) FILTER (WHERE a.accion IN ('lectura_fotos', 'lectura_lomos'))::int AS lecturas
                    FROM generate_series((now() AT TIME ZONE 'America/Bogota')::date - 29, (now() AT TIME ZONE 'America/Bogota')::date, interval '1 day') d
                    LEFT JOIN actividad a ON (a.creado_en AT TIME ZONE 'America/Bogota')::date = d::date
                    GROUP BY d ORDER BY d`),
        pool.query(`SELECT accion, count(*)::int AS n FROM actividad WHERE creado_en > now() - interval '30 days'
                    GROUP BY accion ORDER BY n DESC`),
      ]);
      res.json({
        usuarios: { ...usuarios.rows[0], activos7: activos.rows[0].d7, activos30: activos.rows[0].d30 },
        ingresosFallidos7: activos.rows[0].fallidos7,
        libros: { ...libros.rows[0], porUsuario: porUsuario.rows },
        porDia: porDia.rows,
        acciones: acciones.rows,
        retencionDias: actividad.dias,
      });
    } catch (e) { error500(res, 'uso', e); }
  });

  // ── Ajustes ────────────────────────────────────────────────────────
  app.get('/api/admin/ajustes', ...soloAdmin, async (req, res) => {
    try {
      res.json({ registro_abierto: (await ajustes.leer('registro_abierto', false)) === true, correo: !!correo?.disponible, retencionDias: actividad.dias });
    } catch (e) { error500(res, 'ajustes', e); }
  });

  app.put('/api/admin/ajustes', ...soloAdmin, express.json({ limit: '2kb' }), async (req, res) => {
    const abierto = req.body?.registro_abierto;
    if (typeof abierto !== 'boolean') return res.status(400).json({ error: 'Ajuste no válido', codigo: 'datos' });
    try {
      await ajustes.guardar('registro_abierto', abierto);
      registrar(req, 'ajustes_cambiados', { detalle: { registro_abierto: abierto } });
      res.json({ registro_abierto: abierto, correo: !!correo?.disponible, retencionDias: actividad.dias });
    } catch (e) { error500(res, 'guardar ajustes', e); }
  });
};

module.exports.celdaCsv = celdaCsv;
module.exports.csv = csv;
