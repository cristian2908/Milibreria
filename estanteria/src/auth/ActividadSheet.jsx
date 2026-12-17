import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n.jsx';
import Hoja from './Hoja.jsx';
import { adminApi, mensajeError, usuariosApi } from './session.js';

/** Qué se muestra del detalle de cada evento (nunca hay contraseñas ni códigos). */
function resumen(a, t) {
  const d = a.detalle || {};
  const partes = [];
  if (d.titulo) partes.push(`«${d.titulo}»`);
  if (d.usuario && d.usuario !== a.usuario) partes.push(d.usuario);
  if (d.rol) partes.push(t(`roles.${d.rol}`));
  if (d.campos?.length) partes.push(t('activity.fields', { c: d.campos.join(', ') }));
  if (d.formato) partes.push(String(d.formato).toUpperCase());
  if (typeof d.filas === 'number') partes.push(t('activity.rows', { n: d.filas }));
  if (typeof d.lomos === 'number') partes.push(t('activity.spines', { n: d.lomos }));
  if (d.proveedor) partes.push(d.proveedor);
  if (d.cuenta_existe === false) partes.push(t('activity.noAccount'));
  if (typeof d.registro_abierto === 'boolean') partes.push(t(d.registro_abierto ? 'activity.signupOn' : 'activity.signupOff'));
  if (d.correo_en_uso) partes.push(t('activity.emailInUse'));
  return partes.join(' · ');
}

/** Registro de actividad y uso de la app (solo admin). */
export default function ActividadSheet({ onClose }) {
  const { t, lang } = useI18n();
  const [uso, setUso] = useState(null);
  const [filtro, setFiltro] = useState({ usuario: '', accion: '', desde: '', hasta: '' });
  const [datos, setDatos] = useState({ actividad: [], total: 0, pagina: 1, acciones: [] });
  const [usuarios, setUsuarios] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const pedido = useRef(0);

  useEffect(() => {
    adminApi.uso().then(setUso).catch((e) => setError(mensajeError(e, t)));
    usuariosApi.lista().then((r) => setUsuarios(r.usuarios)).catch(() => {});
  }, [t]);

  const cargar = useCallback(async (pagina = 1) => {
    const n = ++pedido.current;
    setCargando(true);
    try {
      const r = await adminApi.actividad({ ...filtro, pagina, por: 50 });
      if (n !== pedido.current) return;
      setDatos((d) => ({ ...r, actividad: pagina > 1 ? [...d.actividad, ...r.actividad] : r.actividad }));
      setError('');
    } catch (e) {
      if (n === pedido.current) setError(mensajeError(e, t));
    } finally {
      if (n === pedido.current) setCargando(false);
    }
  }, [filtro, t]);
  useEffect(() => { cargar(1); }, [cargar]);

  async function exportar() {
    setError(''); setAviso('');
    try { setAviso(t('master.exported', { f: await adminApi.descargar('/admin/actividad/exportar', filtro) })); }
    catch (e) { setError(mensajeError(e, t)); }
  }

  const set = (k) => (e) => setFiltro((f) => ({ ...f, [k]: e.target.value }));
  const fecha = (iso) => new Date(iso).toLocaleString(lang === 'en' ? 'en-US' : 'es-CO', { dateStyle: 'short', timeStyle: 'short' });
  const maxDia = Math.max(1, ...(uso?.porDia || []).map((d) => d.usuarios));

  return (
    <Hoja titulo={t('activity.title')} onClose={onClose} className="sheet-wide"
      pie={<button type="button" className="btn btn-ghost" onClick={onClose}>{t('account.done')}</button>}>
      {uso ? (
        <>
          <div className="stats" role="list">
            <Cifra n={uso.usuarios.activos7} label={t('activity.active7')} sub={t('activity.ofTotal', { n: uso.usuarios.total })} />
            <Cifra n={uso.usuarios.pendientes} label={t('activity.pending')} />
            <Cifra n={uso.libros.total} label={t('activity.books')} sub={t('activity.new30', { n: uso.libros.nuevos30 })} />
            <Cifra n={uso.ingresosFallidos7} label={t('activity.failed7')} alerta={uso.ingresosFallidos7 >= 20} />
          </div>
          <figure className="per-day">
            <figcaption>{t('activity.perDay')}</figcaption>
            <div className="bars" role="img" aria-label={t('activity.perDayAria', { n: uso.porDia.reduce((s, d) => s + d.usuarios, 0) })}>
              {uso.porDia.map((d) => (
                <span key={d.dia} className="bar" style={{ height: `${Math.max(3, (d.usuarios / maxDia) * 100)}%` }}
                  title={`${d.dia}: ${d.usuarios} · ${t('activity.booksShort', { n: d.libros })} · ${t('activity.readsShort', { n: d.lecturas })}`} />
              ))}
            </div>
            <div className="bars-axis"><span>{uso.porDia[0]?.dia}</span><span>{uso.porDia.at(-1)?.dia}</span></div>
          </figure>
          <p className="field-hint">{t('activity.retention', { n: uso.retencionDias })}</p>
        </>
      ) : null}

      <h3 className="sub-title">{t('activity.log')}</h3>
      <div className="master-filters">
        <label className="field"><span className="field-label">{t('master.owner')}</span>
          <select value={filtro.usuario} onChange={set('usuario')}>
            <option value="">{t('master.everyone')}</option>
            {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre} ({u.usuario})</option>)}
          </select></label>
        <label className="field"><span className="field-label">{t('activity.action')}</span>
          <select value={filtro.accion} onChange={set('accion')}>
            <option value="">{t('activity.all')}</option>
            {datos.acciones.map((a) => <option key={a} value={a}>{t(`act.${a}`)}</option>)}
          </select></label>
        <label className="field"><span className="field-label">{t('activity.from')}</span>
          <input type="date" value={filtro.desde} onChange={set('desde')} /></label>
        <label className="field"><span className="field-label">{t('activity.to')}</span>
          <input type="date" value={filtro.hasta} onChange={set('hasta')} /></label>
      </div>
      <div className="master-export">
        <button type="button" className="btn btn-ghost sm" onClick={exportar}>{t('activity.export')}</button>
      </div>
      <p className="ok-msg" role="status" aria-live="polite">{aviso}</p>
      {error ? <p className="err" role="alert">{error}</p> : null}
      <p className="master-count" aria-live="polite">{cargando && !datos.actividad.length ? t('shelf.loading') : t('activity.count', { n: datos.total })}</p>
      <ol className="activity-list">
        {datos.actividad.map((a) => (
          <li key={a.id} className={`activity-row act-${a.accion}`}>
            <time dateTime={a.creado_en}>{fecha(a.creado_en)}</time>
            <span className="activity-who">{a.usuario || t('activity.anonymous')}</span>
            <span className="activity-what">{t(`act.${a.accion}`)}</span>
            {resumen(a, t) ? <span className="activity-detail">{resumen(a, t)}</span> : null}
            {a.ip ? <span className="activity-ip">IP {a.ip}</span> : null}
          </li>
        ))}
      </ol>
      {datos.actividad.length < datos.total ? (
        <button type="button" className="btn btn-ghost" disabled={cargando} onClick={() => cargar(datos.pagina + 1)}>{t('master.more')}</button>
      ) : null}
    </Hoja>
  );
}

function Cifra({ n, label, sub, alerta }) {
  return (
    <div className={`stat ${alerta ? 'is-alert' : ''}`} role="listitem">
      <span className="stat-n">{n}</span>
      <span className="stat-label">{label}</span>
      {sub ? <span className="stat-sub">{sub}</span> : null}
    </div>
  );
}
