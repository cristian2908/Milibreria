import { useEffect, useRef, useState } from 'react';
import { PhotoTile, autoCrop } from './AddBookSheet.jsx';
import Hoja from '../auth/Hoja.jsx';
import { fileToImage, renderImage } from '../scan/image.js';
import { useI18n } from '../i18n.jsx';

/**
 * Carátula opcional de un libro: tomar foto, elegir de la galería, arrastrar o quitar.
 * value: { dataUrl, aspect } | null. Si el libro se reconoce en la foto, se recorta solo.
 */
export default function CoverField({ value, onChange, onBusy }) {
  const { t } = useI18n();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);
  useEffect(() => () => { turn.current++; }, []);

  const load = async (file) => {
    if (!file) return;
    const n = ++turn.current;
    setErr('');
    if (/hei[cf]/i.test(`${file.type} ${file.name || ''}`)) { setErr('sheet.heic'); return; }
    if (file.type && !file.type.startsWith('image/')) { setErr('sheet.notImage'); return; }
    setBusy(true); onBusy?.(true);
    try {
      const img = await fileToImage(file);
      const { quad } = await autoCrop(img);
      const out = await renderImage(img, { maxSide: 640, quality: 0.8, ...(quad ? { quad } : {}) });
      if (n === turn.current) onChange(out);
    } catch {
      if (n === turn.current) setErr('sheet.cantOpen');
    }
    if (n === turn.current) { setBusy(false); onBusy?.(false); }
  };

  return (
    <div className="cover-field">
      <PhotoTile
        label={t('wish.cover')} preview={value}
        onPick={(e) => { const f = e.target.files?.[0]; e.target.value = ''; load(f); }}
        onDropFile={load} onClear={() => onChange(null)}
      />
      <p className="photo-help" aria-live="polite">{busy ? t('wish.coverBusy') : null}</p>
      {err ? <p className="err" role="alert">{t(err)}</p> : null}
    </div>
  );
}

/** Agregar la carátula a un libro que se guardó sin ella. */
export function CoverSheet({ book, onSave, onClose }) {
  const { t } = useI18n();
  const [cover, setCover] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    if (!cover) return;
    setSaving(true); setErr('');
    try { await onSave({ cover: cover.dataUrl, aspect: cover.aspect }); onClose(); }
    catch (ex) { setErr(ex.message || t('sheet.saveFail')); setSaving(false); }
  };
  return (
    <Hoja titulo={t('cover.add')} onClose={onClose} onSubmit={submit}
      pie={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{t('sheet.cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={!cover || busy || saving}>{t(saving ? 'sheet.saving' : 'cover.save')}</button>
      </>}>
      <p className="sheet-intro">{book.title}</p>
      <CoverField value={cover} onChange={setCover} onBusy={setBusy} />
      {err ? <p className="err" role="alert">{err}</p> : null}
    </Hoja>
  );
}
