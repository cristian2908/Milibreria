import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n.jsx';
import { CampoClave } from './LoginScreen.jsx';
import { cuentaApi, mensajeError } from './session.js';

const CORREO = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/i;

function errorCuenta(e, t) {
  const porCodigo = { cerrado: 'reg.closed', lleno: 'reg.full', existe: 'reg.userTaken', codigo: 'reg.badCode', sin_correo: 'forgot.noMail' };
  return porCodigo[e?.codigo] ? t(porCodigo[e.codigo]) : mensajeError(e, t);
}

/** Campo de código de 6 dígitos (el teléfono ofrece pegarlo desde el correo). */
function CampoCodigo({ id, value, onChange, inputRef }) {
  const { t } = useI18n();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>{t('reg.code')}</label>
      <input id={id} ref={inputRef} className="code-input" value={value} inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]*" maxLength={6} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))} />
    </div>
  );
}

/**
 * Pedir una cuenta: nombre, usuario, correo y contraseña, con la autorización de datos.
 * Después, si el servidor envía correos, el código de verificación. La cuenta queda en
 * espera hasta que el administrador la apruebe.
 */
export function PedirCuenta({ conCorreo, onVolver }) {
  const { t } = useI18n();
  const [f, setF] = useState({ nombre: '', usuario: '', correo: '', ciudad: '', contrasena: '', repite: '', acepto: false, sitio_web: '' });
  const [paso, setPaso] = useState('datos'); // datos → codigo → listo
  const [codigo, setCodigo] = useState('');
  const [error, setError] = useState('');
  const [nota, setNota] = useState('');
  const [enviando, setEnviando] = useState(false);
  const primero = useRef(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  useEffect(() => { primero.current?.focus(); }, [paso]);

  async function pedir(e) {
    e.preventDefault();
    if (enviando) return;
    const correo = f.correo.trim();
    if (!f.nombre.trim()) return setError(t('reg.fillName'));
    if (!/^[\p{L}\p{N}._@+-]{3,60}$/u.test(f.usuario.trim())) return setError(t('users.badLogin'));
    if (!CORREO.test(correo)) return setError(t('reg.badEmail'));
    if (f.contrasena.length < 10) return setError(t('account.tooShort'));
    if (f.contrasena !== f.repite) return setError(t('account.noMatch'));
    if (!f.acepto) return setError(t('reg.mustAccept'));
    setEnviando(true); setError('');
    try {
      const r = await cuentaApi.registrar({
        nombre: f.nombre.trim(), usuario: f.usuario.trim(), correo, ciudad: f.ciudad.trim(), contrasena: f.contrasena, acepto: true, sitio_web: f.sitio_web,
      });
      setF((x) => ({ ...x, contrasena: '', repite: '' }));
      setPaso(r.verificar ? 'codigo' : 'listo');
    } catch (err) {
      setError(errorCuenta(err, t));
    } finally {
      setEnviando(false);
    }
  }

  async function verificar(e) {
    e.preventDefault();
    if (codigo.length !== 6) return setError(t('reg.codeLength'));
    setEnviando(true); setError('');
    try {
      await cuentaApi.verificar(f.correo.trim(), codigo);
      setPaso('listo');
    } catch (err) {
      setError(errorCuenta(err, t));
    } finally {
      setEnviando(false);
    }
  }

  async function reenviar() {
    setError(''); setNota('');
    try { await cuentaApi.reenviar(f.correo.trim()); setNota(t('reg.resent')); } catch (err) { setError(errorCuenta(err, t)); }
  }

  if (paso === 'listo') {
    return (
      <div className="auth-form form">
        <h2 className="auth-title">{t('reg.sentTitle')}</h2>
        <p className="auth-note" role="status">{t('reg.sent')}</p>
        <button type="button" className="btn btn-primary" onClick={onVolver}>{t('reg.backToLogin')}</button>
      </div>
    );
  }

  if (paso === 'codigo') {
    return (
      <form className="auth-form form" onSubmit={verificar} noValidate>
        <h2 className="auth-title">{t('reg.verifyTitle')}</h2>
        <p className="sheet-intro">{t('reg.verifyIntro', { correo: f.correo.trim() })}</p>
        <CampoCodigo id="reg-codigo" inputRef={primero} value={codigo} onChange={setCodigo} />
        <p className="err auth-err" role="alert" aria-live="assertive">{error}</p>
        {nota ? <p className="ok-msg" role="status">{nota}</p> : null}
        <button type="submit" className="btn btn-primary" disabled={enviando}>{t(enviando ? 'reg.verifying' : 'reg.verify')}</button>
        <div className="auth-links">
          <button type="button" className="link-btn" onClick={reenviar}>{t('reg.resend')}</button>
          <button type="button" className="link-btn" onClick={() => setPaso('listo')}>{t('reg.later')}</button>
        </div>
      </form>
    );
  }

  return (
    <form className="auth-form form" onSubmit={pedir} noValidate>
      <h2 className="auth-title">{t('reg.title')}</h2>
      <p className="sheet-intro">{t('reg.intro')}</p>
      <div className="field">
        <label className="field-label" htmlFor="reg-nombre">{t('users.name')}</label>
        <input id="reg-nombre" ref={primero} value={f.nombre} onChange={set('nombre')} autoComplete="name" maxLength={80} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="reg-usuario">{t('reg.user')}</label>
        <input id="reg-usuario" value={f.usuario} onChange={set('usuario')} autoComplete="username" autoCapitalize="none"
          autoCorrect="off" spellCheck={false} maxLength={60} aria-describedby="reg-usuario-hint" />
        <span id="reg-usuario-hint" className="field-hint">{t('reg.userHint')}</span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="reg-correo">{t('reg.email')}</label>
        <input id="reg-correo" type="email" value={f.correo} onChange={set('correo')} autoComplete="email" autoCapitalize="none"
          spellCheck={false} maxLength={254} aria-describedby={conCorreo ? 'reg-correo-hint' : undefined} />
        {conCorreo ? <span id="reg-correo-hint" className="field-hint">{t('reg.emailHint')}</span> : null}
      </div>
      <div className="field">
        <label className="field-label" htmlFor="reg-ciudad">{t('profile.city')}</label>
        <input id="reg-ciudad" value={f.ciudad} onChange={set('ciudad')} autoComplete="address-level2" maxLength={80} />
      </div>
      <CampoClave id="reg-clave" label={t('auth.password')} value={f.contrasena} onChange={set('contrasena')} autoComplete="new-password" hint={t('reg.passwordRule')} />
      <CampoClave id="reg-repite" label={t('account.repeat')} value={f.repite} onChange={set('repite')} autoComplete="new-password" />
      {/* trampa para robots: las personas no la ven ni llegan a ella con el teclado */}
      <div className="hp" aria-hidden="true">
        <label htmlFor="reg-sitio">Sitio web</label>
        <input id="reg-sitio" tabIndex={-1} autoComplete="off" value={f.sitio_web} onChange={set('sitio_web')} />
      </div>
      <label className="check">
        <input type="checkbox" checked={f.acepto} onChange={set('acepto')} />
        <span>{t('reg.consent')}</span>
      </label>
      <p className="err auth-err" role="alert" aria-live="assertive">{error}</p>
      <button type="submit" className="btn btn-primary" disabled={enviando}>{t(enviando ? 'reg.sending' : 'reg.send')}</button>
      <button type="button" className="link-btn auth-back" onClick={onVolver}>{t('reg.backToLogin')}</button>
    </form>
  );
}

/** Olvidé mi contraseña: correo → código → contraseña nueva. */
export function OlvideClave({ onVolver, onListo }) {
  const { t } = useI18n();
  const [paso, setPaso] = useState('correo');
  const [correo, setCorreo] = useState('');
  const [codigo, setCodigo] = useState('');
  const [nueva, setNueva] = useState('');
  const [repite, setRepite] = useState('');
  const [error, setError] = useState('');
  const [nota, setNota] = useState('');
  const [enviando, setEnviando] = useState(false);
  const primero = useRef(null);
  useEffect(() => { primero.current?.focus(); }, [paso]);

  async function pedirCodigo(e) {
    e?.preventDefault();
    if (!CORREO.test(correo.trim())) return setError(t('reg.badEmail'));
    setEnviando(true); setError('');
    try {
      await cuentaApi.olvido(correo.trim());
      setNota(t('forgot.sent'));
      setPaso('codigo');
    } catch (err) {
      setError(errorCuenta(err, t));
    } finally {
      setEnviando(false);
    }
  }

  async function cambiar(e) {
    e.preventDefault();
    if (codigo.length !== 6) return setError(t('reg.codeLength'));
    if (nueva.length < 10) return setError(t('account.tooShort'));
    if (nueva !== repite) return setError(t('account.noMatch'));
    setEnviando(true); setError('');
    try {
      await cuentaApi.restablecer(correo.trim(), codigo, nueva);
      onListo();
    } catch (err) {
      setError(errorCuenta(err, t));
    } finally {
      setEnviando(false);
    }
  }

  if (paso === 'correo') {
    return (
      <form className="auth-form form" onSubmit={pedirCodigo} noValidate>
        <h2 className="auth-title">{t('forgot.title')}</h2>
        <p className="sheet-intro">{t('forgot.intro')}</p>
        <div className="field">
          <label className="field-label" htmlFor="olv-correo">{t('reg.email')}</label>
          <input id="olv-correo" ref={primero} type="email" value={correo} onChange={(e) => setCorreo(e.target.value)}
            autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={254} />
        </div>
        <p className="err auth-err" role="alert" aria-live="assertive">{error}</p>
        <button type="submit" className="btn btn-primary" disabled={enviando}>{t(enviando ? 'reg.sending' : 'forgot.send')}</button>
        <button type="button" className="link-btn auth-back" onClick={onVolver}>{t('reg.backToLogin')}</button>
      </form>
    );
  }

  return (
    <form className="auth-form form" onSubmit={cambiar} noValidate>
      <h2 className="auth-title">{t('forgot.title')}</h2>
      {nota ? <p className="auth-note" role="status">{nota}</p> : null}
      <CampoCodigo id="olv-codigo" inputRef={primero} value={codigo} onChange={setCodigo} />
      <CampoClave id="olv-nueva" label={t('account.new')} value={nueva} onChange={(e) => setNueva(e.target.value)} autoComplete="new-password" hint={t('reg.passwordRule')} />
      <CampoClave id="olv-repite" label={t('account.repeat')} value={repite} onChange={(e) => setRepite(e.target.value)} autoComplete="new-password" />
      <p className="err auth-err" role="alert" aria-live="assertive">{error}</p>
      <button type="submit" className="btn btn-primary" disabled={enviando}>{t(enviando ? 'sheet.saving' : 'forgot.save')}</button>
      <div className="auth-links">
        <button type="button" className="link-btn" onClick={() => pedirCodigo()}>{t('reg.resend')}</button>
        <button type="button" className="link-btn" onClick={onVolver}>{t('reg.backToLogin')}</button>
      </div>
    </form>
  );
}
