import { useState } from 'react';
import { useI18n } from '../i18n.jsx';
import Hoja from './Hoja.jsx';
import { CampoClave } from './LoginScreen.jsx';
import { cambiarContrasenaApi, mensajeError } from './session.js';

export default function PasswordSheet({ onClose }) {
  const { t } = useI18n();
  const [f, setF] = useState({ actual: '', nueva: '', repite: '' });
  const [error, setError] = useState('');
  const [listo, setListo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function enviar(e) {
    e.preventDefault();
    if (!f.actual) return setError(t('account.fillCurrent'));
    if (f.nueva.length < 10) return setError(t('account.tooShort'));
    if (f.nueva !== f.repite) return setError(t('account.noMatch'));
    if (f.nueva === f.actual) return setError(t('account.same'));
    setEnviando(true); setError('');
    try {
      await cambiarContrasenaApi(f.actual, f.nueva);
      setListo(true);
    } catch (err) {
      setError(err.codigo === 'credenciales' ? t('account.wrongCurrent') : mensajeError(err, t));
    } finally {
      setEnviando(false);
    }
  }

  if (listo) {
    return (
      <Hoja titulo={t('account.password')} onClose={onClose}
        pie={<button type="button" className="btn btn-primary" onClick={onClose}>{t('account.done')}</button>}>
        <p className="ok-msg" role="status">{t('account.changed')}</p>
      </Hoja>
    );
  }

  return (
    <Hoja titulo={t('account.password')} onClose={onClose} onSubmit={enviar}
      pie={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{t('sheet.cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={enviando}>{t(enviando ? 'sheet.saving' : 'account.save')}</button>
      </>}>
      <CampoClave id="pw-actual" label={t('account.current')} value={f.actual} onChange={set('actual')} autoComplete="current-password" />
      <CampoClave id="pw-nueva" label={t('account.new')} value={f.nueva} onChange={set('nueva')} autoComplete="new-password" hint={t('account.rule')} />
      <CampoClave id="pw-repite" label={t('account.repeat')} value={f.repite} onChange={set('repite')} autoComplete="new-password" />
      <p className="err" role="alert">{error}</p>
    </Hoja>
  );
}
