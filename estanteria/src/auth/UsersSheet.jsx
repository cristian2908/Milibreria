import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../i18n.jsx';
import Hoja from './Hoja.jsx';
import { adminApi, contrasenaTemporal, mensajeError, usuariosApi } from './session.js';

const ROLES = ['admin', 'editor', 'lector'];

function errorUsuarios(e, t) {
  const porCodigo = {
    existe: 'users.exists', ultimo_admin: 'users.lastAdmin', propia: 'users.self', tiene_libros: 'users.hasBooks', correo_existe: 'users.emailTaken',
  };
  if (e?.codigo === 'datos' && e?.message) return e.message; // la API dice qué falta (p. ej. contraseña débil)
  return porCodigo[e?.codigo] ? t(porCodigo[e.codigo]) : mensajeError(e, t);
}

/** Administración de usuarios (solo admin). */
// Sin HTTPS las contraseñas viajan sin cifrar: se avisa antes de abrir el registro a otras personas.
function sinHttps() {
  const { protocol, hostname } = window.location;
  return protocol !== 'https:' && hostname !== 'localhost' && hostname !== '127.0.0.1';
}

export default function UsersSheet({ yo, onClose }) {
  const { t } = useI18n();
  const [lista, setLista] = useState(null);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [abierto, setAbierto] = useState(null); // id con acciones abiertas
  const [nuevo, setNuevo] = useState(false);

  const [ajustes, setAjustes] = useState(null);

  const cargar = useCallback(() => {
    usuariosApi.lista().then((r) => setLista(r.usuarios)).catch((e) => setError(errorUsuarios(e, t)));
  }, [t]);
  useEffect(cargar, [cargar]);
  useEffect(() => { adminApi.ajustes().then(setAjustes).catch(() => {}); }, []);

  const hecho = (msg) => { setAviso(msg); setError(''); cargar(); };
  const pendientes = (lista || []).filter((u) => u.estado === 'pendiente');
  const cuentas = (lista || []).filter((u) => u.estado !== 'pendiente');

  async function cambiarRegistro(abierto) {
    setAjustes((a) => ({ ...a, registro_abierto: abierto })); // se ve al instante; si falla, vuelve atrás
    try {
      setAjustes(await adminApi.guardarAjustes({ registro_abierto: abierto }));
      setAviso(t(abierto ? 'users.signupOpened' : 'users.signupClosed')); setError('');
    } catch (e) {
      setAjustes((a) => ({ ...a, registro_abierto: !abierto }));
      setError(errorUsuarios(e, t));
    }
  }

  return (
    <Hoja titulo={t('users.title')} onClose={onClose} className="sheet-users"
      pie={<button type="button" className="btn btn-ghost" onClick={onClose}>{t('account.done')}</button>}>
      <p className="sheet-intro">{t('users.intro')}</p>
      <ul className="roles-help">
        {ROLES.map((r) => <li key={r}><strong>{t(`roles.${r}`)}:</strong> {t(`roles.${r}Hint`)}</li>)}
      </ul>
      {ajustes ? (
        <div className="admin-setting">
          <label className="check">
            <input type="checkbox" checked={ajustes.registro_abierto} onChange={(e) => cambiarRegistro(e.target.checked)} />
            <span><strong>{t('users.signupToggle')}</strong><br />{t('users.signupHint')}</span>
          </label>
          <p className="field-hint">{t(ajustes.correo ? 'users.mailOn' : 'users.mailOff')}</p>
          {sinHttps() ? <p className="field-hint warn-text">{t('users.httpWarn')}</p> : null}
        </div>
      ) : null}
      <p className="ok-msg" role="status" aria-live="polite">{aviso}</p>
      {error ? <p className="err" role="alert">{error}</p> : null}

      {pendientes.length ? (
        <section className="requests" aria-label={t('users.requests')}>
          <h3 className="sub-title">{t('users.requests')} <span className="count-pill">{pendientes.length}</span></h3>
          <ul className="users">
            {pendientes.map((u) => (
              <Solicitud key={u.id} u={u} onListo={hecho} onError={(msg) => { setError(msg); setAviso(''); }} />
            ))}
          </ul>
        </section>
      ) : null}

      {nuevo ? (
        <NuevoUsuario onCancel={() => setNuevo(false)} onCreado={(u, clave) => { setNuevo(false); hecho(t('users.created', { u: u.usuario, clave })); }} />
      ) : (
        <button type="button" className="btn btn-scan" onClick={() => { setNuevo(true); setAviso(''); }}>{t('users.add')}</button>
      )}

      {!lista ? <p className="sheet-intro" role="status">{t('shelf.loading')}</p> : (
        <ul className="users" aria-label={t('users.title')}>
          {cuentas.map((u) => (
            <li key={u.id} className={`user-row ${u.estado === 'bloqueado' ? 'is-blocked' : ''}`}>
              <div className="user-main">
                <span className="user-name">{u.nombre}{String(u.id) === String(yo.id) ? <em> · {t('users.you')}</em> : null}</span>
                <span className="user-login">{u.usuario}{u.correo && u.correo !== u.usuario ? ` · ${u.correo}` : ''}</span>
                <span className="user-meta">
                  {u.estado === 'bloqueado' ? <span className="state-pill">{t('users.blocked')}</span> : null}
                  {u.correo ? <span>{t(u.correoVerificado ? 'users.emailOk' : 'users.emailUnverified')}</span> : null}
                  {u.ciudad ? <span>{u.ciudad}</span> : null}
                  {u.ultimoAcceso ? <span>{t('users.lastSeen', { f: new Date(u.ultimoAcceso).toLocaleDateString() })}</span> : null}
                  {typeof u.libros === 'number' ? <span>{t('users.books', { n: u.libros })}</span> : null}
                </span>
              </div>
              <span className={`role-pill role-${u.rol}`}>{t(`roles.${u.rol}`)}</span>
              <button type="button" className="link-btn" aria-expanded={abierto === u.id}
                aria-label={t('users.actionsFor', { u: u.nombre })} onClick={() => setAbierto(abierto === u.id ? null : u.id)}>
                {t(abierto === u.id ? 'users.close' : 'users.manage')}
              </button>
              {abierto === u.id ? (
                <Acciones u={u} esYo={String(u.id) === String(yo.id)}
                  onListo={(msg) => { setAbierto(null); hecho(msg); }} onError={(msg) => { setError(msg); setAviso(''); }} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Hoja>
  );
}

function NuevoUsuario({ onCancel, onCreado }) {
  const { t } = useI18n();
  const [f, setF] = useState({ usuario: '', nombre: '', correo: '', rol: 'editor', contrasena: contrasenaTemporal() });
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function crear() {
    if (!/^[\p{L}\p{N}._@+-]{3,60}$/u.test(f.usuario)) return setError(t('users.badLogin'));
    if (f.contrasena.length < 10) return setError(t('account.tooShort'));
    setEnviando(true); setError('');
    try {
      const { correo, ...resto } = f;
      const r = await usuariosApi.crear({ ...resto, ...(correo.trim() ? { correo: correo.trim() } : {}) });
      onCreado(r.usuario, f.contrasena);
    } catch (e) {
      setError(errorUsuarios(e, t));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <fieldset className="user-new">
      <legend>{t('users.add')}</legend>
      <div className="row2">
        <label className="field"><span className="field-label">{t('users.login')}</span>
          <input value={f.usuario} onChange={set('usuario')} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={60} /></label>
        <label className="field"><span className="field-label">{t('users.name')}</span>
          <input value={f.nombre} onChange={set('nombre')} autoComplete="off" maxLength={80} /></label>
      </div>
      <div className="row2">
        <label className="field"><span className="field-label">{t('users.emailOptional')}</span>
          <input type="email" value={f.correo} onChange={set('correo')} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254} /></label>
        <label className="field"><span className="field-label">{t('users.role')}</span>
          <select value={f.rol} onChange={set('rol')}>{ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select></label>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="nuevo-clave">{t('users.tempPassword')}</label>
        <div className="pw">
          <input id="nuevo-clave" value={f.contrasena} onChange={set('contrasena')} autoComplete="off" spellCheck={false} maxLength={200} aria-describedby="nuevo-clave-hint" />
          <button type="button" className="pw-toggle pw-text" onClick={() => setF((x) => ({ ...x, contrasena: contrasenaTemporal() }))}>{t('users.generate')}</button>
        </div>
        <span id="nuevo-clave-hint" className="field-hint">{t('users.tempHint')}</span>
      </div>
      {error ? <p className="err" role="alert">{error}</p> : null}
      <div className="user-actions">
        <button type="button" className="btn btn-ghost sm" onClick={onCancel}>{t('sheet.cancel')}</button>
        <button type="button" className="btn btn-primary sm" disabled={enviando} onClick={crear}>{t(enviando ? 'sheet.saving' : 'users.create')}</button>
      </div>
    </fieldset>
  );
}

function Acciones({ u, esYo, onListo, onError }) {
  const { t } = useI18n();
  const [rol, setRol] = useState(u.rol);
  const [correo, setCorreo] = useState(u.correo || '');
  const [clave, setClave] = useState(null);
  const [borrando, setBorrando] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const hacer = async (fn, msg) => {
    setOcupado(true);
    try { await fn(); onListo(msg); } catch (e) { onError(errorUsuarios(e, t)); } finally { setOcupado(false); }
  };

  return (
    <div className="user-panel">
      <div className="user-actions">
        <label className="field grow"><span className="field-label">{t('users.role')}</span>
          <select value={rol} onChange={(e) => setRol(e.target.value)} disabled={ocupado}>
            {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
          </select></label>
        <button type="button" className="btn btn-ghost sm" disabled={ocupado || rol === u.rol}
          onClick={() => hacer(() => usuariosApi.cambiar(u.id, { rol }), t('users.roleChanged', { u: u.nombre }))}>{t('users.saveRole')}</button>
      </div>

      <div className="user-actions">
        <label className="field grow"><span className="field-label">{t('reg.email')}</span>
          <input type="email" value={correo} onChange={(e) => setCorreo(e.target.value)} autoComplete="off" autoCapitalize="none"
            spellCheck={false} maxLength={254} disabled={ocupado} /></label>
        <button type="button" className="btn btn-ghost sm" disabled={ocupado || correo.trim().toLowerCase() === (u.correo || '')}
          onClick={() => hacer(() => usuariosApi.cambiar(u.id, { correo: correo.trim() || null }), t('users.emailSaved', { u: u.nombre }))}>{t('users.saveEmail')}</button>
      </div>

      {esYo ? null : (
        <button type="button" className="link-btn" disabled={ocupado}
          onClick={() => hacer(() => usuariosApi.cambiar(u.id, { estado: u.estado === 'bloqueado' ? 'activo' : 'bloqueado' }),
            t(u.estado === 'bloqueado' ? 'users.unblocked' : 'users.blockedDone', { u: u.nombre }))}>
          {t(u.estado === 'bloqueado' ? 'users.unblock' : 'users.block')}
        </button>
      )}

      {clave === null ? (
        <button type="button" className="link-btn" onClick={() => setClave(contrasenaTemporal())}>{t('users.resetPassword')}</button>
      ) : (
        <div className="user-actions">
          <label className="field grow"><span className="field-label">{t('users.tempPassword')}</span>
            <input value={clave} onChange={(e) => setClave(e.target.value)} autoComplete="off" spellCheck={false} maxLength={200} /></label>
          <button type="button" className="btn btn-ghost sm" disabled={ocupado || clave.length < 10}
            onClick={() => hacer(() => usuariosApi.cambiar(u.id, { contrasena: clave }), t('users.passwordSet', { u: u.nombre, clave }))}>{t('users.setPassword')}</button>
        </div>
      )}

      {esYo ? null : !borrando ? (
        <button type="button" className="link-btn danger-link" onClick={() => setBorrando(true)}>{t('users.delete')}</button>
      ) : (
        <div className="user-confirm" role="group" aria-label={t('users.delete')}>
          <p>{t('users.confirmDelete', { u: u.nombre })}</p>
          <div className="user-actions">
            <button type="button" className="btn btn-ghost sm" onClick={() => setBorrando(false)}>{t('sheet.cancel')}</button>
            <button type="button" className="btn btn-danger sm" disabled={ocupado}
              onClick={() => hacer(() => usuariosApi.borrar(u.id), t('users.deleted', { u: u.nombre }))}>{t('users.deleteYes')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Solicitud de cuenta: aprobar con un rol, o rechazar (se borra). */
function Solicitud({ u, onListo, onError }) {
  const { t } = useI18n();
  const [rol, setRol] = useState('editor');
  const [rechazando, setRechazando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const hacer = async (fn, msg) => {
    setOcupado(true);
    try { await fn(); onListo(msg); } catch (e) { onError(errorUsuarios(e, t)); } finally { setOcupado(false); }
  };
  return (
    <li className="user-row request">
      <div className="user-main">
        <span className="user-name">{u.nombre}</span>
        <span className="user-login">{u.usuario} · {u.correo}</span>
        <span className="user-meta">
          <span>{t(u.correoVerificado ? 'users.emailOk' : 'users.emailUnverified')}</span>
          {u.ciudad ? <span>{u.ciudad}</span> : null}
          {u.creadoEn ? <span>{t('users.requested', { f: new Date(u.creadoEn).toLocaleString() })}</span> : null}
        </span>
      </div>
      {!rechazando ? (
        <div className="user-actions request-actions">
          <label className="field grow"><span className="field-label">{t('users.role')}</span>
            <select value={rol} onChange={(e) => setRol(e.target.value)} disabled={ocupado}>
              {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
            </select></label>
          <button type="button" className="btn btn-primary sm" disabled={ocupado}
            onClick={() => hacer(() => usuariosApi.aprobar(u.id, rol), t('users.approved', { u: u.nombre }))}>{t('users.approve')}</button>
          <button type="button" className="btn btn-ghost sm" disabled={ocupado} onClick={() => setRechazando(true)}>{t('users.reject')}</button>
        </div>
      ) : (
        <div className="user-confirm" role="group" aria-label={t('users.reject')}>
          <p>{t('users.confirmReject', { u: u.nombre })}</p>
          <div className="user-actions">
            <button type="button" className="btn btn-ghost sm" onClick={() => setRechazando(false)}>{t('sheet.cancel')}</button>
            <button type="button" className="btn btn-danger sm" disabled={ocupado}
              onClick={() => hacer(() => usuariosApi.rechazar(u.id), t('users.rejected', { u: u.nombre }))}>{t('users.rejectYes')}</button>
          </div>
        </div>
      )}
    </li>
  );
}
