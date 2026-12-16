import { useEffect, useMemo, useRef, useState } from 'react';
import { FORMATS, READ_STATUS } from '../bookshelf/status.js';
import { fileToImage, renderImage } from '../scan/image.js';
import { analyzeShelf } from '../scan/analyze.js';
import { recorteLomo } from '../scan/lomos.js';
import { fold } from '../search.js';
import { useI18n } from '../i18n.jsx';
import { PhotoTile, Seg } from './SheetParts.jsx';

let seq = 0;
const key = () => `l${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * Pestaña «Repisa»: una foto con muchos lomos → lista para revisar → se agregan los marcados.
 * Cada foto nueva se suma a la lista (sirve para una estantería grande, repisa por repisa).
 */
export default function ShelfScan({ active, source, token, books = [], canScan, provider, onSave }) {
  const { t } = useI18n();
  const [photo, setPhoto] = useState(null);          // { img, preview }
  const [scan, setScan] = useState({ state: 'idle', msg: '' });
  const [items, setItems] = useState([]);            // libros leídos para revisar
  const [unread, setUnread] = useState([]);          // lomos que no se pudieron leer
  const [lastCount, setLastCount] = useState(null);  // resumen de la última foto
  const [missing, setMissing] = useState(0);          // lomos contados que el modelo no listó
  const [format, setFormat] = useState('fisico');
  const [readStatus, setReadStatus] = useState('pendiente');
  const [saving, setSaving] = useState(null);        // { done, total }
  const [err, setErr] = useState('');
  const [photoErr, setPhotoErr] = useState('');
  const abortRef = useRef(null);

  const owned = useMemo(() => new Set((books || []).map((b) => fold(b.title).trim())), [books]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const loadFile = async (file) => {
    if (!file) return;
    setPhotoErr('');
    const name = (file.name || '').toLowerCase();
    if (/hei[cf]$/.test(name) || /hei[cf]/.test(file.type)) { setPhotoErr('sheet.heic'); return; }
    if (file.type && !file.type.startsWith('image/')) { setPhotoErr('sheet.notImage'); return; }
    try {
      const img = await fileToImage(file);
      const preview = await renderImage(img, { maxSide: 900, quality: 0.8 });
      setPhoto({ img, preview });
      setScan({ state: 'idle', msg: '' });
    } catch { setPhotoErr('sheet.cantOpen'); }
  };

  // Pegar una imagen mientras la pestaña está abierta
  useEffect(() => {
    if (!active) return undefined;
    const onPaste = (e) => {
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
      if (!item) return;
      e.preventDefault();
      loadFile(item.getAsFile());
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [active]);

  const read = async () => {
    if (!photo) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setScan({ state: 'reading', msg: 'shelf.reading' });
    setErr('');
    try {
      // los lomos tienen letra pequeña: se manda más resolución que en la portada
      const full = await renderImage(photo.img, { maxSide: 2000, quality: 0.86 });
      const r = await analyzeShelf(full, { source, token, signal: ctrl.signal });
      const seen = new Set(items.map((i) => fold(i.titulo).trim()));
      const nuevos = [], sinLeer = [];
      for (const l of r.libros) {
        const { thumb, color } = recorteLomo(photo.img, l.caja);
        if (l.legible === 'no' || !l.titulo) { sinLeer.push({ key: key(), thumb, texto: l.texto_lomo }); continue; }
        const f = fold(l.titulo).trim();
        const dup = owned.has(f);
        const repetido = seen.has(f);
        seen.add(f);
        if (repetido) continue; // ya está en la lista (otra foto de la misma repisa)
        nuevos.push({
          key: key(), titulo: l.titulo, autor: l.autor || '', editorial: l.editorial || '',
          texto: l.texto_lomo || '', revisar: l.revisar, dup, thumb, color, sel: !dup,
        });
      }
      setItems((list) => [...list, ...nuevos]);
      setUnread((list) => [...list, ...sinLeer]);
      setMissing((m) => m + Math.max(0, r.lomos_contados - r.libros.length));
      const legibles = r.libros.length - sinLeer.length;
      setLastCount({ total: r.lomos_contados, read: legibles, unread: Math.max(0, r.lomos_contados - legibles) });
      setScan({ state: 'done', msg: r.libros.length ? 'shelf.readDone' : 'shelf.readNone' });
    } catch (ex) {
      if (ex.name === 'AbortError') return;
      const msg = ex.code === 'not_granted' ? 'sheet.readNotGranted'
        : ex.code === 'rate_limited' ? 'sheet.readRate'
        : ex.code === 'unavailable' ? 'sheet.readUnavailable'
        : 'shelf.readFail';
      setScan({ state: 'error', msg });
    }
  };

  const edit = (k, field) => (e) => setItems((list) => list.map((i) => (i.key === k ? { ...i, [field]: e.target.value } : i)));
  const toggle = (k) => setItems((list) => list.map((i) => (i.key === k ? { ...i, sel: !i.sel } : i)));
  const selected = items.filter((i) => i.sel && i.titulo.trim());
  const allOn = items.length > 0 && items.every((i) => i.sel);
  const setAll = (v) => setItems((list) => list.map((i) => ({ ...i, sel: v })));

  const saveAll = async () => {
    if (!selected.length) return;
    setErr('');
    const total = selected.length;
    setSaving({ done: 0, total });
    let done = 0;
    for (const it of selected) {
      const book = {
        id: `local-${key()}`,
        title: it.titulo.trim(),
        author: it.autor.trim(),
        publisher: it.editorial.trim(),
        pages: null, isbn: '', description: '', note: '', categories: [],
        format, readStatus,
        cover: '', backCover: '', aspect: null,
        spineColor: it.color || '',
        viaFoto: true,
      };
      try {
        await onSave(book);
      } catch (ex) {
        setErr(t('shelf.saveStopped', { n: done, total, e: ex.message || t('sheet.saveFail') }));
        break;
      }
      done++;
      setItems((list) => list.filter((i) => i.key !== it.key));
      setSaving({ done, total });
    }
    setSaving(null);
    if (done === total) setScan({ state: 'done', msg: 'shelf.saved', n: done });
  };

  const clearAll = () => {
    abortRef.current?.abort();
    setPhoto(null); setItems([]); setUnread([]); setMissing(0); setLastCount(null); setErr('');
    setScan({ state: 'idle', msg: '' });
  };

  const busy = scan.state === 'reading' || !!saving;
  const savedMsg = scan.msg === 'shelf.saved';

  return (
    <div className="shelfscan">
      <div className="shots shots-one">
        <PhotoTile label={t('shelf.photo')} required preview={photo?.preview}
          onPick={(e) => { const f = e.target.files?.[0]; e.target.value = ''; loadFile(f); }}
          onDropFile={loadFile} onClear={() => setPhoto(null)} />
      </div>
      {photoErr ? <p className="err" role="alert">{t(photoErr)}</p> : null}
      <p className="photo-help">{t('shelf.photoHelp')}</p>

      <div className="scan">
        <button type="button" className="btn btn-scan" disabled={!photo || busy || canScan === false} onClick={read}>
          {scan.state === 'reading' ? <span className="spinner" aria-hidden="true" /> : (
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 3.5v13M7.5 3.5v13M11 5l3.2 11.2M3 16.5h14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          )}
          {t(scan.state === 'reading' ? 'shelf.readingBtn' : items.length || unread.length ? 'shelf.readMore' : 'shelf.read')}
        </button>
        <p className={`scan-msg is-${scan.state}`} aria-live="polite">
          {t(canScan === false ? 'sheet.readNoScan'
            : scan.msg || (!photo ? 'shelf.readFirst' : provider === 'openrouter' ? 'sheet.readUsesOpenRouter' : 'sheet.readUsesClaude'), scan)}
        </p>
        {lastCount && !savedMsg ? (
          <p className="shelf-sum">{t('shelf.summary', lastCount)}</p>
        ) : null}
      </div>

      {items.length ? (
        <>
          <div className="shelf-head">
            <label className="toggle">
              <input type="checkbox" checked={allOn} onChange={(e) => setAll(e.target.checked)} disabled={busy} />
              <span>{t('shelf.selectAll', { n: items.length })}</span>
            </label>
            <button type="button" className="link" onClick={clearAll} disabled={busy}>{t('shelf.clear')}</button>
          </div>
          <ul className="shelf-list">
            {items.map((it) => (
              <li key={it.key} className={`shelf-item ${it.sel ? 'on' : ''}`}>
                <input type="checkbox" checked={it.sel} onChange={() => toggle(it.key)} disabled={busy}
                  aria-label={t('shelf.include', { title: it.titulo })} />
                <span className="shelf-thumb" style={{ background: it.color || undefined }}>
                  {it.thumb ? <img src={it.thumb} alt="" /> : null}
                </span>
                <span className="shelf-fields">
                  <input value={it.titulo} onChange={edit(it.key, 'titulo')} disabled={busy}
                    aria-label={t('sheet.fTitle')} placeholder={t('sheet.fTitle')} />
                  <input value={it.autor} onChange={edit(it.key, 'autor')} disabled={busy}
                    aria-label={t('sheet.fAuthor')} placeholder={t('shelf.noAuthor')} />
                  {it.dup || it.revisar ? (
                    <span className="shelf-flags">
                      {it.dup ? <span className="flag flag-dup">{t('shelf.dup')}</span> : null}
                      {it.revisar ? <span className="flag flag-warn" title={it.texto}>{t('shelf.check')}</span> : null}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>

          <Seg label={t('shelf.allFormat')} value={format} onChange={setFormat}
            options={Object.keys(FORMATS).map((k) => [k, t(`format.${k}`)])} />
          <Seg label={t('shelf.allReading')} value={readStatus} onChange={setReadStatus}
            options={Object.entries(READ_STATUS).map(([k, st]) => [k, t(`status.${k}`), st.color])} />
        </>
      ) : null}

      {unread.length + missing ? (
        <div className="shelf-unread">
          <p>{t('shelf.unread', { n: unread.length + missing })}</p>
          <div className="shelf-unread-row">
            {unread.filter((u) => u.thumb).slice(0, 24).map((u) => (
              <span key={u.key} className="shelf-thumb" title={u.texto || ''}><img src={u.thumb} alt="" /></span>
            ))}
          </div>
        </div>
      ) : null}

      {err ? <p className="err" role="alert">{err}</p> : null}

      {items.length ? (
        <button type="button" className="btn btn-primary shelf-save" disabled={!selected.length || busy} onClick={saveAll}>
          {saving ? t('shelf.saving', saving) : t('shelf.save', { n: selected.length })}
        </button>
      ) : null}
    </div>
  );
}
