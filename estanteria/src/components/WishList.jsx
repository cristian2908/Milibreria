import { useEffect, useRef, useState } from 'react';
import { colorFromString, css, readableText } from '../bookshelf/color.js';
import Hoja from '../auth/Hoja.jsx';
import CoverField from './CoverField.jsx';
import { useI18n } from '../i18n.jsx';

export const PRIOS = ['alta', 'media', 'baja'];
const rank = (w) => (PRIOS.indexOf(w.prio) + 1) || PRIOS.length + 1;

/** Carátula del deseo; si no tiene, una tapa de color con el título. */
function WishCover({ wish }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [wish.cover]);
  if (wish.cover && !broken) return <img className="wish-cover" src={wish.cover} alt="" loading="lazy" onError={() => setBroken(true)} />;
  const bg = colorFromString(wish.title);
  return <span className="wish-cover is-blank" aria-hidden="true" style={{ background: css(bg), color: css(readableText(bg)) }}>{wish.title}</span>;
}

/**
 * Lista de deseos: libros que la persona aún no tiene, con quién los recomendó.
 *  - onGot(wish): ya lo tiene, pasa a la estantería
 */
export default function WishList({ wishes, canEdit, onAdd, onEdit, onGot }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState('');

  if (!wishes.length) {
    return (
      <div className="empty empty-shelf">
        <h2>{t('wish.emptyTitle')}</h2>
        <p>{t(canEdit ? 'wish.emptyText' : 'empty.readonly')}</p>
        {canEdit ? <div className="empty-actions"><button type="button" className="btn btn-primary" onClick={onAdd}>{t('wish.add')}</button></div> : null}
      </div>
    );
  }

  const got = async (w) => {
    setBusy(w.id); setErr('');
    try { await onGot(w); } catch { setErr(t('save.error')); }
    setBusy(null);
  };

  return (
    <>
      {err ? <p className="err wish-err" role="alert">{err}</p> : null}
      <ul className="wishes">
        {[...wishes].sort((a, b) => rank(a) - rank(b)).map((w) => (
          <li key={w.id} className="wish">
            <WishCover wish={w} />
            <div className="wish-main">
              <h2>{w.title}</h2>
              {w.author ? <p>{w.author}</p> : null}
              {w.who ? <p>{t('wish.by', { who: w.who })}</p> : null}
              {w.why ? <p className="wish-why">{w.why}</p> : null}
              {PRIOS.includes(w.prio) ? <p className={`wish-prio is-${w.prio}`}>{t(`wish.prio_${w.prio}`)}</p> : null}
              {canEdit ? (
                <div className="wish-actions">
                  <button type="button" className="btn btn-scan sm" disabled={busy === w.id} onClick={() => got(w)} aria-label={`${t('wish.got')}: ${w.title}`}>{t('wish.got')}</button>
                  <button type="button" className="btn btn-ghost sm" onClick={() => onEdit(w)} aria-label={`${t('wish.edit')}: ${w.title}`}>{t('wish.edit')}</button>
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Crear o cambiar un deseo. Solo el título es obligatorio. */
export function WishSheet({ wish, canUpload = true, onSave, onDelete, onClose }) {
  const { t } = useI18n();
  const [f, setF] = useState({ title: wish?.title || '', author: wish?.author || '', who: wish?.who || '', why: wish?.why || '', prio: PRIOS.includes(wish?.prio) ? wish.prio : 'media' });
  const first = wish?.cover ? { dataUrl: wish.cover, aspect: wish.aspect } : null;
  const [cover, setCover] = useState(first);
  const [coverBusy, setCoverBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState('');
  const title = useRef(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const run = async (fn) => {
    setSaving(true); setErr('');
    try { await fn(); onClose(); } catch (ex) { setErr(ex.message || t('sheet.saveFail')); setSaving(false); }
  };
  const submit = (e) => {
    e.preventDefault();
    if (!f.title.trim()) { setErr(t('sheet.titleRequired')); title.current?.focus(); return; }
    const data = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]));
    if ((cover?.dataUrl || '') !== (first?.dataUrl || '')) { data.cover = cover?.dataUrl || ''; data.aspect = cover?.aspect || null; }
    run(() => onSave(data));
  };

  return (
    <Hoja titulo={t(wish ? 'wish.editTitle' : 'wish.add')} onClose={onClose} onSubmit={submit}
      pie={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{t('sheet.cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={saving || coverBusy}>{t(saving ? 'sheet.saving' : 'wish.save')}</button>
      </>}>
      <label className="field"><span className="field-label">{t('sheet.fTitle')}</span>
        <input ref={title} value={f.title} onChange={set('title')} maxLength={300} required autoComplete="off" /></label>
      <label className="field"><span className="field-label">{t('sheet.fAuthor')}</span>
        <input value={f.author} onChange={set('author')} maxLength={300} autoComplete="off" /></label>
      <label className="field"><span className="field-label">{t('wish.who')}</span>
        <input value={f.who} onChange={set('who')} maxLength={120} autoComplete="off" /></label>
      <label className="field"><span className="field-label">{t('wish.why')}</span>
        <textarea rows={2} value={f.why} onChange={set('why')} maxLength={2000} /></label>
      <div className="field">
        <span className="field-label">{t('wish.prio')}</span>
        <div className="seg" role="radiogroup" aria-label={t('wish.prio')}>
          {PRIOS.map((p) => (
            <button key={p} type="button" role="radio" aria-checked={f.prio === p} className={f.prio === p ? 'on' : ''}
              onClick={() => setF((x) => ({ ...x, prio: p }))}>{t(`wish.p_${p}`)}</button>
          ))}
        </div>
      </div>
      {canUpload ? <CoverField value={cover} onChange={setCover} onBusy={setCoverBusy} /> : null}
      {err ? <p className="err" role="alert">{err}</p> : null}
      {wish ? (
        <div className="danger">
          {asking ? (
            <>
              <span>{t('wish.deleteAsk', { title: wish.title })}</span>
              <button type="button" className="btn btn-danger" disabled={saving} onClick={() => run(onDelete)}>{t('delete.yes')}</button>
              <button type="button" className="btn btn-ghost" onClick={() => setAsking(false)}>{t('delete.no')}</button>
            </>
          ) : <button type="button" className="link danger-link" onClick={() => setAsking(true)}>{t('wish.delete')}</button>}
        </div>
      ) : null}
    </Hoja>
  );
}
