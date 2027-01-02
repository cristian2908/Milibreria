import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n.jsx';
import Hoja from './Hoja.jsx';
import { adminApi, mensajeError, usuariosApi } from './session.js';

const ESTADOS = ['pendiente', 'leyendo', 'leido'];
const ORDENES = ['titulo', 'autor', 'usuario', 'reciente'];

/**
 * Maestro de libros (solo admin): todos los libros de la base del servidor, de todas las
 * personas. Buscar, filtrar, editar, pasar a otra persona, borrar y exportar.
 */
export default function MaestroSheet({ onClose, onCambio }) {
  const { t } = useI18n();
  const [filtro, setFiltro] = useState({ q: '', usuario: '', orden: 'titulo' });
  const [datos, setDatos] = useState({ libros: [], total: 0, pagina: 1 });
  const [cargando, setCargando] = useState(true);
  const [usuarios, setUsuarios] = useState([]);
  const [abierto, setAbierto] = useState(null);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const pedido = useRef(0);

  useEffect(() => { usuariosApi.lista().then((r) => setUsuarios(r.usuarios)).catch(() => {}); }, []);

  const cargar = useCallback(async (pagina = 1) => {
    const n = ++pedido.current;
    setCargando(true);
    try {
      const r = await adminApi.libros({ ...filtro, pagina, por: 50 });
      if (n !== pedido.current) return;
      setDatos((d) => ({ ...r, libros: pagina > 1 ? [...d.libros, ...r.libros] : r.libros }));
      setError('');
    } catch (e) {
      if (n === pedido.current) setError(mensajeError(e, t));
    } finally {
      if (n === pedido.current) setCargando(false);
    }
  }, [filtro, t]);

  // la búsqueda espera a que se deje de escribir
  useEffect(() => { const id = setTimeout(() => cargar(1), 250); return () => clearTimeout(id); }, [cargar]);

  async function exportar(formato) {
    setError(''); setAviso('');
    try {
      const nombre = await adminApi.descargar('/admin/exportar', { formato, usuario: filtro.usuario, q: filtro.q });
      setAviso(t('master.exported', { f: nombre }));
    } catch (e) { setError(mensajeError(e, t)); }
  }

  const set = (k) => (e) => setFiltro((f) => ({ ...f, [k]: e.target.value }));
  const listo = (msg) => { setAbierto(null); setAviso(msg); cargar(1); onCambio?.(); };

  return (
    <Hoja titulo={t('master.title')} onClose={onClose} className="sheet-wide"
      pie={<button type="button" className="btn btn-ghost" onClick={onClose}>{t('account.done')}</button>}>
      <p className="sheet-intro">{t('master.intro')}</p>
      <div className="master-filters">
        <label className="field grow"><span className="field-label">{t('master.search')}</span>
          <input type="search" value={filtro.q} onChange={set('q')} maxLength={100} placeholder={t('master.searchPh')} /></label>
        <label className="field"><span className="field-label">{t('master.owner')}</span>
          <select value={filtro.usuario} onChange={set('usuario')}>
            <option value="">{t('master.everyone')}</option>
            {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre} ({u.usuario})</option>)}
          </select></label>
        <label className="field"><span className="field-label">{t('master.order')}</span>
          <select value={filtro.orden} onChange={set('orden')}>
            {ORDENES.map((o) => <option key={o} value={o}>{t(`master.order_${o}`)}</option>)}
          </select></label>
      </div>
      <div className="master-export">
        <button type="button" className="btn btn-ghost sm" onClick={() => exportar('csv')}>{t('master.exportCsv')}</button>
        <button type="button" className="btn btn-ghost sm" onClick={() => exportar('json')}>{t('master.exportJson')}</button>
        <span className="field-hint">{t('master.exportHint')}</span>
      </div>
      <p className="ok-msg" role="status" aria-live="polite">{aviso}</p>
      {error ? <p className="err" role="alert">{error}</p> : null}

      <p className="master-count" aria-live="polite">{cargando && !datos.libros.length ? t('shelf.loading') : t('master.count', { n: datos.total })}</p>
      <ul className="master-list" aria-label={t('master.title')}>
        {datos.libros.map((l) => (
          <li key={l.id} className="master-row">
            <button type="button" className="master-item" aria-expanded={abierto === l.id} onClick={() => setAbierto(abierto === l.id ? null : l.id)}>
              <span className="master-title">{l.titulo}</span>
              <span className="master-meta">
                {[l.autor, l.dueno, t(l.deseo ? 'master.wish' : `master.state_${l.estado_lectura || 'pendiente'}`)].filter(Boolean).join(' · ')}
              </span>
            </button>
            {abierto === l.id ? (
              <EditarLibro libro={l} usuarios={usuarios} onListo={listo} onError={(m) => { setError(m); setAviso(''); }} />
            ) : null}
          </li>
        ))}
      </ul>
      {datos.libros.length < datos.total ? (
        <button type="button" className="btn btn-ghost" disabled={cargando} onClick={() => cargar(datos.pagina + 1)}>{t('master.more')}</button>
      ) : null}
    </Hoja>
  );
}

function EditarLibro({ libro, usuarios, onListo, onError }) {
  const { t } = useI18n();
  const [f, setF] = useState({
    titulo: libro.titulo || '', autor: libro.autor || '', editorial: libro.editorial || '', isbn: libro.isbn || '',
    paginas: libro.paginas ?? '', estado_lectura: libro.estado_lectura || 'pendiente', usuario_id: String(libro.usuario_id ?? ''),
  });
  const [borrando, setBorrando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function guardar() {
    if (!f.titulo.trim()) return onError(t('master.needTitle'));
    const cambios = {};
    for (const k of ['titulo', 'autor', 'editorial', 'isbn', 'estado_lectura']) if ((libro[k] || '') !== f[k]) cambios[k] = f[k];
    if (String(libro.paginas ?? '') !== String(f.paginas)) cambios.paginas = f.paginas === '' ? null : Number(f.paginas);
    if (f.usuario_id && f.usuario_id !== String(libro.usuario_id)) cambios.usuario_id = f.usuario_id;
    if (!Object.keys(cambios).length) return onListo(t('master.noChanges'));
    setOcupado(true);
    try { await adminApi.editarLibro(libro.id, cambios); onListo(t('master.saved', { t: f.titulo })); }
    catch (e) { onError(mensajeError(e, t)); }
    finally { setOcupado(false); }
  }

  async function borrar() {
    setOcupado(true);
    try { await adminApi.borrarLibro(libro.id); onListo(t('master.deleted', { t: libro.titulo })); }
    catch (e) { onError(mensajeError(e, t)); setOcupado(false); }
  }

  return (
    <div className="user-panel master-edit">
      <label className="field"><span className="field-label">{t('sheet.fTitle')}</span>
        <input value={f.titulo} onChange={set('titulo')} maxLength={300} /></label>
      <div className="row2">
        <label className="field"><span className="field-label">{t('sheet.fAuthor')}</span>
          <input value={f.autor} onChange={set('autor')} maxLength={300} /></label>
        <label className="field"><span className="field-label">{t('master.publisher')}</span>
          <input value={f.editorial} onChange={set('editorial')} maxLength={200} /></label>
      </div>
      <div className="row2">
        <label className="field"><span className="field-label">ISBN</span>
          <input value={f.isbn} onChange={set('isbn')} inputMode="numeric" maxLength={20} /></label>
        <label className="field"><span className="field-label">{t('master.pages')}</span>
          <input value={f.paginas} onChange={set('paginas')} inputMode="numeric" maxLength={5} /></label>
      </div>
      <div className="row2">
        <label className="field"><span className="field-label">{t('master.state')}</span>
          <select value={f.estado_lectura} onChange={set('estado_lectura')}>
            {ESTADOS.map((e) => <option key={e} value={e}>{t(`master.state_${e}`)}</option>)}
          </select></label>
        <label className="field"><span className="field-label">{t('master.owner')}</span>
          <select value={f.usuario_id} onChange={set('usuario_id')}>
            {!usuarios.some((u) => String(u.id) === f.usuario_id) ? <option value={f.usuario_id}>{libro.dueno}</option> : null}
            {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre} ({u.usuario})</option>)}
          </select></label>
      </div>
      {!borrando ? (
        <div className="user-actions">
          <button type="button" className="link-btn danger-link" onClick={() => setBorrando(true)}>{t('master.delete')}</button>
          <span className="grow" />
          <button type="button" className="btn btn-primary sm" disabled={ocupado} onClick={guardar}>{t(ocupado ? 'sheet.saving' : 'master.save')}</button>
        </div>
      ) : (
        <div className="user-confirm" role="group" aria-label={t('master.delete')}>
          <p>{t('master.confirmDelete', { t: libro.titulo, u: libro.dueno })}</p>
          <div className="user-actions">
            <button type="button" className="btn btn-ghost sm" onClick={() => setBorrando(false)}>{t('sheet.cancel')}</button>
            <button type="button" className="btn btn-danger sm" disabled={ocupado} onClick={borrar}>{t('users.deleteYes')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
