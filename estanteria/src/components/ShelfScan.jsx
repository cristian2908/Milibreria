import { useEffect, useRef, useState } from 'react';
import { fileToImage, renderImage } from '../scan/image.js';
import { analyzeShelf } from '../scan/analyze.js';
import { prepararEstante, recortarLomo, tituloClave } from '../scan/lomosImagen.js';
import CategoryPicker from './CategoryPicker.jsx';
import { cleanCategory } from '../search.js';
import { useI18n } from '../i18n.jsx';

/**
 * Varios libros con una sola foto del estante: la IA lee cada lomo, aquí se
 * recorta y se guardan su foto y sus colores (fondo y título) tal como se ven.
 * Se presenta una lista para revisar antes de agregar.
 */
export default function ShelfScan({ tabs, onSave, onDone, onCancel, source, token, categories = [], existingTitles = [], canScan, provider, PhotoTile }) {
  const { t, lang } = useI18n();
  const [photo, setPhoto] = useState(null);       // { img, preview }
  const [scan, setScan] = useState({ state: 'idle', msg: '' });
  const [items, setItems] = useState([]);          // lomos leídos
  const [cats, setCats] = useState([]);
  const [suggested, setSuggested] = useState([]);
  const [saving, setSaving] = useState(null);      // { n, total }
  const [err, setErr] = useState('');
  const abortRef = useRef(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const ya = new Set(existingTitles.map(tituloClave));

  const loadFile = async (file) => {
    if (!file) return;
    setErr('');
    const name = (file.name || '').toLowerCase();
    if (/hei[cf]$/.test(name) || /hei[cf]/.test(file.type)) { setErr(t('sheet.heic')); return; }
    if (file.type && !file.type.startsWith('image/')) { setErr(t('sheet.notImage')); return; }
    try {
      const img = await fileToImage(file);
      const preview = await renderImage(img, { maxSide: 900, quality: 0.8 });
      abortRef.current?.abort();
      setPhoto({ img, preview }); setItems([]); setScan({ state: 'idle', msg: '' });
    } catch { setErr(t('sheet.cantOpen')); }
  };
  const pick = (e) => { const f = e.target.files?.[0]; e.target.value = ''; loadFile(f); };

  const leer = async () => {
    if (!photo) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setScan({ state: 'reading', msg: 'shelf.reading' }); setErr(''); setItems([]);
    try {
      const foto = await renderImage(photo.img, { maxSide: 1600, quality: 0.86 });
      const libros = await analyzeShelf(foto, { source, token, signal: ctrl.signal, categories, lang });
      if (ctrl.signal.aborted) return;
      if (!libros.length) { setScan({ state: 'error', msg: 'shelf.none' }); return; }
      setScan({ state: 'reading', msg: 'shelf.cutting' });
      const base = prepararEstante(photo.img);
      const out = [];
      for (const [i, l] of libros.entries()) {
        let lomo = null;
        if (l.caja) { try { lomo = await recortarLomo(base, l.caja); } catch { lomo = null; } }
        const repetido = ya.has(tituloClave(l.titulo));
        out.push({ key: `${i}-${l.titulo}`, ...l, lomo, repetido, on: !repetido });
      }
      if (ctrl.signal.aborted) return;
      setItems(out);
      const sug = [...new Set(libros.flatMap((l) => l.categorias).map(cleanCategory).filter(Boolean))].slice(0, 4);
      setSuggested(sug);
      setCats((c) => (c.length ? c : sug.slice(0, 1)));
      const bajas = out.filter((x) => x.confianza === 'baja').length;
      setScan({ state: 'done', msg: bajas ? 'shelf.doneLow' : 'shelf.done' });
    } catch (ex) {
      if (ex.name === 'AbortError') return;
      const msg = ex.code === 'not_granted' ? 'sheet.readNotGranted'
        : ex.code === 'rate_limited' ? 'sheet.readRate'
        : ex.code === 'unavailable' ? 'sheet.readUnavailable'
        : 'shelf.fail';
      setScan({ state: 'error', msg });
    }
  };

  const edit = (key, patch) => setItems((list) => list.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const elegidos = items.filter((x) => x.on && x.titulo?.trim());

  const guardar = async () => {
    if (!elegidos.length || saving) return;
    setErr('');
    let n = 0;
    setSaving({ n, total: elegidos.length });
    for (const x of elegidos) {
      const book = {
        id: `local-${Date.now().toString(36)}-${n}`,
        title: x.titulo.trim(),
        author: (x.autor || '').trim(),
        publisher: (x.editorial || '').trim(),
        pages: null, isbn: x.isbn || '', description: '', note: '',
        format: 'fisico', readStatus: 'pendiente',
        categories: cats,
        cover: '', backCover: '', aspect: null,
        spine: x.lomo?.dataUrl || '',
        spineColor: x.lomo?.spineColor || '',
        spineInk: x.lomo?.spineInk || '',
        viaFoto: true,
      };
      try {
        await onSave(book);
      } catch (ex) {
        // los que ya se guardaron salen de la lista: reintentar no los repite
        setItems((list) => list.filter((y) => !elegidos.slice(0, n).includes(y)));
        setErr(ex.message || t('sheet.saveFail'));
        setSaving(null);
        return;
      }
      n++;
      setSaving({ n, total: elegidos.length });
    }
    setSaving(null);
    onDone();
  };

  const reading = scan.state === 'reading';

  return (
    <>
      <div className="sheet-body">
        {tabs}
        <p className="sheet-intro">{t('shelf.intro')}</p>

        <div className="sheet-cols">
        <div className="shots shots-one">
          <PhotoTile label={t('shelf.photo')} required preview={photo?.preview} onPick={pick} onDropFile={loadFile}
            onClear={() => { abortRef.current?.abort(); setPhoto(null); setItems([]); setScan({ state: 'idle', msg: '' }); }} />
        </div>
        <div className="sheet-col">
        <p className="photo-help">{t('shelf.help')}</p>

        <div className="scan">
          <button type="button" className="btn btn-scan" disabled={!photo || reading || canScan === false || !!saving} onClick={leer}>
            {reading ? <span className="spinner" aria-hidden="true" /> : (
              <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 3v14M8 3v14M12.5 3.5l3.5 13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
            )}
            {t(reading ? 'shelf.readingBtn' : scan.state === 'done' ? (provider === 'lector' ? 'sheet.readLocalAgain' : 'sheet.readAgain') : provider === 'lector' ? 'shelf.readLocal' : 'shelf.read')}
          </button>
          <p className={`scan-msg is-${scan.state}`} aria-live="polite">
            {t(canScan === false ? 'shelf.needsAi' : scan.msg || (!photo ? 'shelf.first' : provider === 'lector' ? 'shelf.readyLocal' : 'shelf.ready'), { n: items.length })}
          </p>
        </div>
        </div>
        </div>

        {items.length ? (
          <fieldset className="form shelf-list" disabled={!!saving}>
            <legend className="field-label">{t('shelf.found', { n: items.length, s: elegidos.length })}</legend>
            {items.map((x) => (
              <div key={x.key} className={`shelf-item ${x.on ? '' : 'off'}`}>
                <label className="shelf-check">
                  <input type="checkbox" checked={x.on} onChange={(e) => edit(x.key, { on: e.target.checked })}
                    aria-label={t('shelf.include', { title: x.titulo })} />
                </label>
                <span className="shelf-spine" style={{ background: x.lomo?.spineColor || 'var(--surface-2)' }}>
                  {x.lomo ? <img src={x.lomo.dataUrl} alt="" /> : null}
                </span>
                <span className="shelf-fields">
                  <input value={x.titulo || ''} onChange={(e) => edit(x.key, { titulo: e.target.value })}
                    aria-label={t('sheet.fTitle')} autoComplete="off" />
                  <input value={x.autor || ''} onChange={(e) => edit(x.key, { autor: e.target.value })}
                    aria-label={t('sheet.fAuthor')} placeholder={t('sheet.fAuthor')} autoComplete="off" />
                  <span className="shelf-meta">
                    {x.lomo?.spineColor ? (
                      <span className="shelf-colors" title={t('shelf.colors')}>
                        <i style={{ background: x.lomo.spineColor }} />
                        {x.lomo.spineInk ? <i style={{ background: x.lomo.spineInk }} /> : null}
                      </span>
                    ) : null}
                    {x.repetido ? <span className="shelf-tag">{t('shelf.dup')}</span> : null}
                    {x.confianza === 'baja' ? <span className="shelf-tag">{t('shelf.low')}</span> : null}
                    {!x.lomo ? <span className="shelf-tag">{t('shelf.noCrop')}</span> : null}
                  </span>
                </span>
              </div>
            ))}
            <CategoryPicker value={cats} onChange={setCats} suggested={suggested}
              all={[...categories, ...suggested.filter((c) => !categories.some((a) => a.toLowerCase() === c.toLowerCase()))]}
              label={t('shelf.cats')} />
          </fieldset>
        ) : null}
        {err ? <p className="err" role="alert">{err}</p> : null}
      </div>

      <footer className="sheet-foot">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={!!saving}>{t('sheet.cancel')}</button>
        <button type="button" className="btn btn-primary" onClick={guardar} disabled={!elegidos.length || !!saving || reading}>
          {saving ? t('shelf.saving', { n: saving.n, total: saving.total }) : t('shelf.add', { n: elegidos.length })}
        </button>
      </footer>
    </>
  );
}
