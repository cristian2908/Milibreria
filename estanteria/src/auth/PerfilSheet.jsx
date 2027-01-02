import { useState } from 'react';
import { useI18n } from '../i18n.jsx';
import Hoja from './Hoja.jsx';
import { guardarPerfilApi, mensajeError } from './session.js';

/** Datos de la persona. La ciudad es opcional y, por ahora, solo informativa. */
export default function PerfilSheet({ usuario, onGuardado, onClose }) {
  const { t } = useI18n();
  const [ciudad, setCiudad] = useState(usuario.ciudad || '');
  const [error, setError] = useState('');
  const [listo, setListo] = useState(false);
  const [enviando, setEnviando] = useState(false);

  async function enviar(e) {
    e.preventDefault();
    setEnviando(true); setError(''); setListo(false);
    try {
      const r = await guardarPerfilApi({ ciudad });
      setCiudad(r.usuario.ciudad);
      onGuardado(r.usuario);
      setListo(true);
    } catch (err) {
      setError(mensajeError(err, t));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Hoja titulo={t('profile.title')} onClose={onClose} onSubmit={enviar}
      pie={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{t('sheet.close')}</button>
        <button type="submit" className="btn btn-primary" disabled={enviando}>{t(enviando ? 'sheet.saving' : 'profile.save')}</button>
      </>}>
      <p className="sheet-intro">
        {[usuario.nombre, usuario.usuario !== usuario.nombre && usuario.usuario, usuario.correo !== usuario.usuario && usuario.correo].filter(Boolean).join(' · ')}
      </p>
      <label className="field"><span className="field-label">{t('profile.city')}</span>
        <input value={ciudad} onChange={(e) => { setCiudad(e.target.value); setListo(false); }} maxLength={80} autoComplete="address-level2" />
        <span className="field-hint">{t('profile.cityHint')}</span></label>
      <p className="ok-msg" role="status">{listo ? t('profile.saved') : ''}</p>
      {error ? <p className="err" role="alert">{error}</p> : null}
    </Hoja>
  );
}
