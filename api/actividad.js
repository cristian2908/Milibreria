// Registro de actividad de los usuarios y del uso de la app.
// Solo agrega filas; nunca guarda contraseñas, tokens, códigos ni el contenido de las fotos.
// Un fallo al registrar nunca corta lo que el usuario estaba haciendo.

const ACCIONES = new Set([
  'ingreso', 'ingreso_fallido', 'ingreso_pendiente', 'abrir_app',
  'registro', 'correo_verificado', 'codigo_reenviado', 'clave_olvido', 'clave_restablecida', 'clave_cambiada', 'perfil_editado',
  'libro_creado', 'libro_editado', 'libro_borrado', 'estante_ordenado', 'lectura_fotos', 'lectura_lomos', 'busqueda_isbn',
  'usuario_creado', 'usuario_editado', 'usuario_borrado', 'usuario_aprobado', 'usuario_rechazado',
  'usuario_bloqueado', 'usuario_desbloqueado', 'admin_libro_editado', 'admin_libro_borrado',
  'exportar_libros', 'exportar_actividad', 'ajustes_cambiados',
]);

const corto = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, n) : null);

/** Solo valores simples y cortos en el detalle (nada de objetos anidados grandes). */
function limpiarDetalle(d) {
  if (!d || typeof d !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(d).slice(0, 20)) {
    if (!/^[a-z_]{1,30}$/.test(k)) continue;
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string') out[k] = corto(v, 200);
    else if (Array.isArray(v)) out[k] = v.slice(0, 30).map((x) => (typeof x === 'string' ? corto(x, 60) : x)).filter((x) => ['string', 'number', 'boolean'].includes(typeof x));
  }
  return Object.keys(out).length ? out : null;
}

function crearActividad(pool, { dias = 365 } = {}) {
  /** registrar(req, accion, { usuario, objeto, objetoId, detalle }) */
  function registrar(req, accion, { usuario = req?.user, objeto = null, objetoId = null, detalle = null } = {}) {
    if (!ACCIONES.has(accion)) { console.error('actividad: acción desconocida', accion); return Promise.resolve(); }
    const fila = [
      usuario?.id ?? null, corto(usuario?.usuario, 120), accion, corto(objeto, 40),
      objetoId == null ? null : corto(String(objetoId), 60), limpiarDetalle(detalle),
      corto(req?.ip, 60), corto(req?.get?.('user-agent'), 200),
    ];
    return pool.query(
      `INSERT INTO actividad (usuario_id, usuario, accion, objeto, objeto_id, detalle, ip, agente)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, fila,
    ).catch((e) => console.error('actividad:', e.message));
  }

  // «abrir la app» se anota a lo sumo una vez por hora por usuario (es para medir el uso)
  const ultimaApertura = new Map();
  function aperturaApp(req) {
    const k = String(req.user?.id), ahora = Date.now();
    if (ahora - (ultimaApertura.get(k) || 0) < 60 * 60 * 1000) return;
    ultimaApertura.set(k, ahora);
    if (ultimaApertura.size > 5000) ultimaApertura.clear();
    registrar(req, 'abrir_app');
  }

  /** Borra lo más viejo que ACTIVIDAD_DIAS y los códigos de correo ya vencidos. */
  async function limpiar() {
    try {
      await pool.query('DELETE FROM actividad WHERE creado_en < now() - make_interval(days => $1)', [dias]);
      await pool.query("DELETE FROM codigos_correo WHERE vence_en < now() - interval '1 day'");
    } catch (e) { console.error('limpiar actividad:', e.message); }
  }

  return { registrar, aperturaApp, limpiar, dias };
}

module.exports = { crearActividad, ACCIONES, limpiarDetalle };
