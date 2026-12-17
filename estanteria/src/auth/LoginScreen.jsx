import { useEffect, useRef, useState } from 'react';
import { LANGS, useI18n } from '../i18n.jsx';
import { usePrefs } from '../prefs.jsx';
import { cuentaApi, entrarApi, mensajeError } from './session.js';
import { OlvideClave, PedirCuenta } from './CuentaSinSesion.jsx';

export function EyeIcon({ open }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.8 10S4.8 4.5 10 4.5 18.2 10 18.2 10 15.2 15.5 10 15.5 1.8 10 1.8 10Z" />
      <circle cx="10" cy="10" r="2.6" />
      {open ? null : <path d="M3 17 17 3" />}
    </svg>
  );
}

/** Campo de contraseña con botón para mostrarla u ocultarla. */
export function CampoClave({ id, label, value, onChange, autoComplete, invalid, describedBy, inputRef, hint }) {
  const { t } = useI18n();
  const [ver, setVer] = useState(false);
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="pw">
        <input
          id={id} ref={inputRef} type={ver ? 'text' : 'password'} value={value} onChange={onChange}
          autoComplete={autoComplete} autoCapitalize="none" autoCorrect="off" spellCheck={false}
          aria-invalid={invalid || undefined} aria-describedby={[describedBy, hint && `${id}-hint`].filter(Boolean).join(' ') || undefined}
          maxLength={200}
        />
        <button type="button" className="pw-toggle" aria-pressed={ver} aria-controls={id}
          aria-label={t(ver ? 'auth.hidePassword' : 'auth.showPassword')} onClick={() => setVer((v) => !v)}>
          <EyeIcon open={!ver} />
        </button>
      </div>
      {hint ? <span id={`${id}-hint`} className="field-hint">{hint}</span> : null}
    </div>
  );
}

export default function LoginScreen({ aviso, onEntrar }) {
  const { t, lang, setLang } = useI18n();
  const { theme, setTheme } = usePrefs();
  const [usuario, setUsuario] = useState('');
  const [clave, setClave] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [modo, setModo] = useState('entrar'); // entrar | pedir | olvido
  const [opciones, setOpciones] = useState({ abierto: false, correo: false });
  const [nota, setNota] = useState('');
  const usuarioRef = useRef(null);
  const claveRef = useRef(null);

  // ¿Se aceptan cuentas nuevas? ¿Hay envío de correo para recuperar la contraseña?
  useEffect(() => { cuentaApi.estado().then(setOpciones).catch(() => {}); }, []);
  useEffect(() => { if (modo === 'entrar') usuarioRef.current?.focus(); }, [modo]);

  async function enviar(e) {
    e.preventDefault();
    if (enviando) return;
    if (!usuario.trim()) { setError(t('auth.fillUser')); usuarioRef.current?.focus(); return; }
    if (!clave) { setError(t('auth.fillPassword')); claveRef.current?.focus(); return; }
    setEnviando(true);
    setError('');
    try {
      const r = await entrarApi(usuario.trim(), clave);
      onEntrar(r.token, r.usuario);
    } catch (err) {
      setError(mensajeError(err, t));
      setClave('');
      claveRef.current?.focus();
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="auth">
      <div className="auth-card">
        <div className="auth-brand">
          <svg className="auth-logo" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
            <rect x="6" y="9" width="7" height="24" rx="1.5" fill="var(--accent)" />
            <rect x="15" y="6" width="7" height="27" rx="1.5" fill="currentColor" opacity=".55" />
            <rect x="24.5" y="11" width="7" height="22" rx="1.5" transform="rotate(-12 28 22)" fill="currentColor" opacity=".3" />
            <path d="M4 34.5h32" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".7" />
          </svg>
          <h1>Mi Biblioteca</h1>
          <p>{t('auth.tagline')}</p>
        </div>

        {modo === 'pedir' ? <PedirCuenta conCorreo={opciones.correo} onVolver={() => setModo('entrar')} /> : null}
        {modo === 'olvido' ? (
          <OlvideClave onVolver={() => setModo('entrar')} onListo={() => { setNota(t('forgot.done')); setModo('entrar'); }} />
        ) : null}

        {modo === 'entrar' ? (<>
        {nota || aviso ? <p className="auth-note" role="status">{nota || t(aviso)}</p> : null}

        <form className="auth-form form" onSubmit={enviar} noValidate>
          <div className="field">
            <label className="field-label" htmlFor="login-usuario">{t('auth.user')}</label>
            <input
              id="login-usuario" ref={usuarioRef} value={usuario} onChange={(e) => setUsuario(e.target.value)}
              autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email"
              aria-invalid={!!error || undefined} aria-describedby={error ? 'login-error' : undefined} maxLength={120}
            />
          </div>
          <CampoClave
            id="login-clave" inputRef={claveRef} label={t('auth.password')} value={clave}
            onChange={(e) => setClave(e.target.value)} autoComplete="current-password"
            invalid={!!error} describedBy={error ? 'login-error' : undefined}
          />
          <p id="login-error" className="err auth-err" role="alert" aria-live="assertive">{error}</p>
          <button type="submit" className="btn btn-primary" disabled={enviando}>
            {t(enviando ? 'auth.entering' : 'auth.enter')}
          </button>
        </form>

        <div className="auth-links">
          {opciones.correo ? <button type="button" className="link-btn" onClick={() => { setError(''); setModo('olvido'); }}>{t('auth.forgot')}</button> : null}
          {opciones.abierto ? <button type="button" className="link-btn" onClick={() => { setError(''); setModo('pedir'); }}>{t('auth.createAccount')}</button> : null}
        </div>
        <p className="auth-foot">{t(opciones.correo ? 'auth.helpMail' : 'auth.help')}</p>
        </>) : null}
      </div>
      <div className="auth-prefs">
        {LANGS.filter(([k]) => k !== lang).map(([k, name]) => (
          <button key={k} type="button" className="link-btn" lang={k} onClick={() => setLang(k)}>{name}</button>
        ))}
        <span aria-hidden="true">·</span>
        <button type="button" className="link-btn" onClick={() => setTheme(theme === 'claro' ? 'oscuro' : 'claro')}>
          {t(theme === 'claro' ? 'auth.darkTheme' : 'auth.lightTheme')}
        </button>
      </div>
    </main>
  );
}
