import { useEffect, useRef, useState } from 'react';
import { FORMATS, READ_STATUS } from '../bookshelf/status.js';
import { fileToImage, renderImage, normalizeBox, imageDataOf } from '../scan/image.js';
import { loadOpenCVFrom, detectBook } from '../scan/cvcrop.js';
import { analyzeCovers, scanInfo } from '../scan/analyze.js';
import CategoryPicker from './CategoryPicker.jsx';
import ShelfScan from './ShelfScan.jsx';
import { cleanCategory } from '../search.js';
import { lookupIsbn } from '../api/libros.js';
import { isbnValido } from '../scan/completar.js';
import { PUBLIC_URL, IN_CLAUDE, OPENCV_URLS } from '../config.js';
import { useI18n } from '../i18n.jsx';
import { useDialogo } from '../useDialogo.js';
import { TACTIL, useMedia } from '../useMedia.js';

const EMPTY = {
  title: '', author: '', pages: '', format: 'fisico', readStatus: 'pendiente',
  description: '', note: '', isbn: '', publisher: '', categories: [],
};

/**
 * Hoja para agregar libros.
 *  - Manual: formulario (+ portada/contraportada opcionales desde la galería)
 *  - Con fotos: foto de portada y contraportada → lectura con IA → revisar → guardar
 */
export default function AddBookSheet({ open, onClose, onSave, source, token, categories = [], canUpload = true, existingTitles = [] }) {
  const { t, lang } = useI18n();
  const [mode, setMode] = useState('fotos');
  const [form, setForm] = useState(EMPTY);
  const [front, setFront] = useState(null); // { img, box, quad, crop: 'buscando'|'listo'|'nada'|'sin-opencv' }
  const [back, setBack] = useState(null);
  const [useCrop, setUseCrop] = useState(true);
  const [preview, setPreview] = useState({ front: null, back: null }); // render final
  const [scan, setScan] = useState({ state: 'idle', msg: '' });
  const [canScan, setCanScan] = useState(null);
  const [provider, setProvider] = useState(null);
  const [canShelf, setCanShelf] = useState(null);
  const [candidatos, setCandidatos] = useState([]); // libros del catálogo que coinciden con el texto leído
  const [readText, setReadText] = useState('');
  const autoRef = useRef({}); // lo que llenó la lectura: { campo: valor }; lo escrito a mano no entra
  const [saving, setSaving] = useState(false);
  const [suggested, setSuggested] = useState([]);
  const [err, setErr] = useState('');
  const abortRef = useRef(null);
  const isbnAbortRef = useRef(null);
  const [isbnLook, setIsbnLook] = useState({ state: 'idle', msg: '', source: '' });
  const [catalogCover, setCatalogCover] = useState(null); // { dataUrl, aspect } del catálogo, si no hay foto
  const canLookup = source === 'api';
  const titleRef = useRef(null);
  const caja = useRef(null);
  const tactil = useMedia(TACTIL);
  useDialogo(caja, open);

  useEffect(() => { scanInfo(source, token).then((i) => { setCanScan(i.available); setProvider(i.provider); setCanShelf(i.shelf); }); }, [source, token]);

  // OpenCV pesa ~4 MB comprimido: se empieza a bajar al abrir la hoja en modo fotos
  useEffect(() => { if (open && mode === 'fotos') loadOpenCVFrom(OPENCV_URLS).catch(() => {}); }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey, true); };
  }, [open, onClose]);

  // Vista final (recortada y reducida) de cada foto
  useEffect(() => {
    let alive = true;
    (async () => {
      const f = front ? await renderImage(front.img, cropOf(front, useCrop, { maxSide: 640, quality: 0.8 })) : null;
      const b = back ? await renderImage(back.img, cropOf(back, useCrop, { maxSide: 640, quality: 0.78 })) : null;
      if (alive) setPreview({ front: f, back: b });
    })();
    return () => { alive = false; };
  }, [front, back, useCrop]);

  const reset = () => {
    abortRef.current?.abort();
    isbnAbortRef.current?.abort();
    setIsbnLook({ state: 'idle', msg: '', source: '' }); setCatalogCover(null);
    autoRef.current = {};
    setForm(EMPTY); setFront(null); setBack(null); setUseCrop(true);
    setScan({ state: 'idle', msg: '' }); setErr(''); setSaving(false); setSuggested([]); setReadText(''); setCandidatos([]);
  };

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target ? e.target.value : e }));

  const [photoErr, setPhotoErr] = useState('');

  const loadFile = async (which, file) => {
    if (!file) return;
    setPhotoErr('');
    const name = (file.name || '').toLowerCase();
    if (/hei[cf]$/.test(name) || /hei[cf]/.test(file.type)) {
      setPhotoErr('sheet.heic');
      return;
    }
    if (file.type && !file.type.startsWith('image/')) { setPhotoErr('sheet.notImage'); return; }
    try {
      const img = await fileToImage(file);
      const setter = which === 'front' ? setFront : setBack;
      setter({ img, box: null, quad: null, crop: 'buscando' });
      if (which === 'front') olvidarLectura();
      if (scan.state === 'done') setScan({ state: 'idle', msg: '' });
      autoCrop(img).then((r) => setter((p) => (p && p.img === img ? { ...p, quad: r.quad, crop: r.crop } : p)));
    } catch {
      setPhotoErr('sheet.cantOpen');
    }
  };

  /** Portada nueva: se quitan los datos que llenó la lectura anterior y no se cambiaron a mano. */
  const olvidarLectura = () => {
    const auto = autoRef.current;
    autoRef.current = {};
    abortRef.current?.abort();
    isbnAbortRef.current?.abort();
    setForm((f) => ({ ...f, ...Object.fromEntries(Object.keys(auto).filter((k) => f[k] === auto[k]).map((k) => [k, EMPTY[k]])) }));
    setCandidatos([]); setReadText(''); setSuggested([]); setCatalogCover(null);
    setIsbnLook({ state: 'idle', msg: '', source: '' });
  };

  /** Pone valores leídos en el formulario y recuerda cuáles fueron. */
  const llenar = (campos) => {
    const v = Object.fromEntries(Object.entries(campos).filter(([, x]) => x));
    Object.assign(autoRef.current, v);
    setForm((f) => ({ ...f, ...v }));
  };

  // Busca el libro en la foto con OpenCV (no bloquea: si falla, se usa la foto completa)
  const autoCrop = async (img) => {
    let cv;
    try { cv = await loadOpenCVFrom(OPENCV_URLS); } catch { return { quad: null, crop: 'sin-opencv' }; }
    try {
      const r = await detectBook(cv, imageDataOf(img, 1200));
      return r.confident ? { quad: r.quad, crop: 'listo' } : { quad: null, crop: 'nada' };
    } catch { return { quad: null, crop: 'nada' }; }
  };

  const pick = (which) => (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    loadFile(which, file);
  };

  // Pegar una imagen (Ctrl+V / mantener pulsado → Pegar): va a la portada, o a la contraportada si ya hay portada
  useEffect(() => {
    if (!open) return undefined;
    const onPaste = (e) => {
      if (mode === 'estante') return;
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
      if (!item) return;
      e.preventDefault();
      loadFile(front ? 'back' : 'front', item.getAsFile());
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, front, mode]);

  const runScan = async () => {
    if (!front) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setScan({ state: 'reading', msg: back ? 'sheet.readingBoth' : 'sheet.readingFront' });
    setErr(''); setCandidatos([]);
    try {
      const opts = { maxSide: 1400, quality: 0.82 };
      const fFull = await renderImage(front.img, useCrop && front.quad ? { ...opts, quad: front.quad } : opts);
      const bFull = back ? await renderImage(back.img, useCrop && back.quad ? { ...opts, quad: back.quad } : opts) : null;
      const r = await analyzeCovers({ front: fFull, back: bFull }, { source, token, signal: ctrl.signal, categories, lang });
      const sugg = (Array.isArray(r.categorias) ? r.categorias : []).map(cleanCategory).filter(Boolean).slice(0, 3);
      setSuggested(sugg);
      setReadText(r.texto_visible || '');
      // la caja de la IA solo se usa si OpenCV no encontró el libro
      setFront((p) => p && (p.quad ? p : { ...p, box: normalizeBox(r.recorte_portada) }));
      setBack((p) => p && (p.quad ? p : { ...p, box: normalizeBox(r.recorte_contraportada) }));
      llenar({
        title: r.titulo, author: r.autor, pages: r.paginas ? String(r.paginas) : '',
        description: r.descripcion, isbn: r.isbn, publisher: r.editorial,
      });
      if (sugg.length && !form.categories.length) llenar({ categories: sugg });
      const low = r.confianza === 'baja';
      const lista = Array.isArray(r.candidatos) ? r.candidatos.filter((c) => c && c.titulo).slice(0, 5) : [];
      setCandidatos(lista);
      const msg = !r.titulo && !r.isbn ? 'sheet.readEmpty'
        : r._ia ? (r._ia === 'rate_limited' ? 'sheet.readIaLimit' : 'sheet.readIaFail')
        : r.titulo && !r.autor ? 'sheet.readNoAuthor'
        : r._descripcion_descartada ? 'sheet.descDiscarded'
        : lista.length ? 'sheet.pickCandidate'
        : r._proveedor === 'lector' && r.isbn && !low ? 'sheet.readIsbn'
        : low ? 'sheet.readLow' : 'sheet.readDone';
      setScan({ state: 'done', msg });
      setTimeout(() => titleRef.current?.focus({ preventScroll: true }), 50);
      // con el ISBN leído, el catálogo completa lo que la foto no trae (páginas sobre todo)
      if (r.isbn && canLookup) searchIsbn(r.isbn, { auto: true });
    } catch (ex) {
      if (ex.name === 'AbortError') return;
      const msg = ex.code === 'not_granted' ? 'sheet.readNotGranted'
        : ex.code === 'rate_limited' ? 'sheet.readRate'
        : ex.code === 'unavailable' ? 'sheet.readUnavailable'
        : 'sheet.readFail';
      setScan({ state: 'error', msg });
    }
  };

  /** El usuario eligió uno de los libros del catálogo: su título y autor reemplazan lo leído. */
  const elegirCandidato = (c) => {
    setCandidatos([]);
    llenar({ title: c.titulo, author: c.autor, isbn: c.isbn });
    setScan({ state: 'done', msg: 'sheet.readDone' });
    if (c.isbn && canLookup) searchIsbn(c.isbn, { auto: true });
  };

  /**
   * Busca el ISBN en el catálogo abierto y completa SOLO los campos vacíos.
   * La portada del catálogo se usa cuando no hay foto propia.
   */
  const searchIsbn = async (value, { auto = false } = {}) => {
    const isbn = isbnValido(value);
    if (!isbn) { setIsbnLook({ state: 'error', msg: 'sheet.isbnInvalid', source: '' }); return; }
    isbnAbortRef.current?.abort();
    const ctrl = new AbortController();
    isbnAbortRef.current = ctrl;
    setIsbnLook({ state: 'busy', msg: 'sheet.isbnSearching', source: '' });
    try {
      const r = await lookupIsbn(isbn, token, ctrl.signal);
      const filled = [];
      setForm((f) => {
        const next = { ...f, isbn: f.isbn.trim() || isbn };
        const put = (k, v, name) => { if (v && !String(f[k] || '').trim()) { next[k] = String(v); autoRef.current[k] = next[k]; filled.push(name); } };
        put('title', r.subtitulo && r.titulo ? `${r.titulo}: ${r.subtitulo}` : r.titulo, 'title');
        put('author', r.autor, 'author');
        put('pages', r.paginas, 'pages');
        put('publisher', r.editorial, 'publisher');
        put('description', r.descripcion, 'description');
        return next;
      });
      let gotCover = false;
      if (r.portada) {
        const aspect = await imageAspect(r.portada);
        if (aspect) { setCatalogCover({ dataUrl: r.portada, aspect }); gotCover = true; }
      }
      if (ctrl.signal.aborted) return;
      const useful = filled.length || gotCover;
      setIsbnLook({
        state: useful ? 'done' : 'idle',
        msg: useful ? 'sheet.isbnDone' : 'sheet.isbnNothingNew',
        source: r.fuente || '',
      });
    } catch (ex) {
      if (ex.name === 'AbortError') return;
      if (auto && ex.code === 'not_found') { setIsbnLook({ state: 'idle', msg: '', source: '' }); return; }
      const msg = ex.code === 'not_found' ? 'sheet.isbnNotFound'
        : ex.code === 'invalid' ? 'sheet.isbnInvalid'
        : ex.code === 'rate_limited' ? 'sheet.isbnRate'
        : 'sheet.isbnFail';
      setIsbnLook({ state: 'error', msg, source: '' });
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (mode === 'estante') return; // la foto del estante guarda con su propio botón
    if (!form.title.trim()) { setErr(t('sheet.titleRequired')); titleRef.current?.focus(); return; }
    setSaving(true); setErr('');
    const pages = parseInt(form.pages, 10);
    const book = {
      id: `local-${Date.now().toString(36)}`,
      title: form.title.trim(),
      author: form.author.trim(),
      pages: Number.isFinite(pages) && pages > 0 ? pages : null,
      format: form.format,
      readStatus: form.readStatus,
      description: form.description.trim(),
      note: form.note.trim(),
      isbn: form.isbn.trim(),
      publisher: form.publisher.trim(),
      categories: form.categories,
      cover: frontShown?.dataUrl || '',
      backCover: preview.back?.dataUrl || '',
      aspect: frontShown?.aspect || null,
      viaFoto: mode === 'fotos',
    };
    try {
      await onSave(book);
      reset();
      onClose();
    } catch (ex) {
      setErr(ex.message || t('sheet.saveFail'));
      setSaving(false);
    }
  };

  if (!open) return null;

  const frontShown = preview.front || catalogCover;
  const photoMode = mode === 'fotos';
  const tabs = (
    <div className="seg tabs" role="tablist">
      {[['fotos', 'sheet.tabPhotos'], ['estante', 'sheet.tabShelf'], ['manual', 'sheet.tabManual']].map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={mode === k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{t(label)}</button>
      ))}
    </div>
  );
  const hasQuads = !!(front?.quad || back?.quad);
  const hasBoxes = hasQuads || !!(front?.box || back?.box);
  const finding = front?.crop === 'buscando' || back?.crop === 'buscando';
  const notFound = [front, back].filter((p) => p?.crop === 'nada').length;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div ref={caja} className="sheet sheet-add" role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="sheet-title" onClick={(e) => e.stopPropagation()}>
      <form className="sheet-form" onSubmit={submit}>
        <header className="sheet-head">
          <h2 id="sheet-title">{t('sheet.title')}</h2>
          <button type="button" className="icon-btn" aria-label={t('sheet.close')} onClick={onClose}>
            <svg width="18" height="18" viewBox="0 0 18 18"><path d="M4 4l10 10M14 4 4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </header>

        {mode === 'estante' ? (
          <ShelfScan
            tabs={tabs} PhotoTile={PhotoTile}
            onSave={(b) => onSave(canUpload ? b : { ...b, spine: '' })}
            onDone={() => { reset(); onClose(); }}
            onCancel={() => { reset(); onClose(); }}
            source={source} token={token} categories={categories} existingTitles={existingTitles} canScan={canShelf === false ? false : canScan} provider={provider}
          />
        ) : (<>
        <div className="sheet-body">
          {tabs}

          <p className="sheet-intro">
            {t(photoMode ? 'sheet.introPhotos' : 'sheet.introManual')}
          </p>

          <div className="sheet-cols">
          <div className="sheet-col">
          <div className="shots">
            <PhotoTile label={t('sheet.front')} required={photoMode && !catalogCover} preview={frontShown} onPick={pick('front')} onDropFile={(f) => loadFile('front', f)} onClear={() => { setFront(null); setCatalogCover(null); }} />
            <PhotoTile label={t('sheet.back')} preview={preview.back} onPick={pick('back')} onDropFile={(f) => loadFile('back', f)} onClear={() => setBack(null)} />
          </div>
          {photoErr ? <p className="err" role="alert">{t(photoErr)}</p> : null}
          <p className="photo-help">
            {t(tactil ? 'sheet.photoHelpTouch' : 'sheet.photoHelp')}
            {IN_CLAUDE ? (
              <>{t('sheet.photoHelpApp1')}<a href={PUBLIC_URL} target="_blank" rel="noopener noreferrer">{t('sheet.photoHelpLink')}</a>{t('sheet.photoHelpApp2')}</>
            ) : null}
          </p>

          {hasBoxes ? (
            <label className="toggle">
              <input type="checkbox" checked={useCrop} onChange={(e) => setUseCrop(e.target.checked)} />
              <span>{t(hasQuads ? 'sheet.cropAuto' : 'sheet.crop')}</span>
            </label>
          ) : null}
          {photoMode && (finding || notFound) ? (
            <p className="crop-msg" aria-live="polite">
              {finding ? <span className="spinner" aria-hidden="true" /> : null}
              {t(finding ? 'sheet.cropFinding' : 'sheet.cropNone')}
            </p>
          ) : null}

          {photoMode ? (
            <div className="scan">
              <button
                type="button" className="btn btn-scan"
                disabled={!front || scan.state === 'reading' || canScan === false}
                onClick={runScan}
              >
                {scan.state === 'reading' ? <span className="spinner" aria-hidden="true" /> : (
                  <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7V4.5A1.5 1.5 0 0 1 4.5 3H7M13 3h2.5A1.5 1.5 0 0 1 17 4.5V7M17 13v2.5a1.5 1.5 0 0 1-1.5 1.5H13M7 17H4.5A1.5 1.5 0 0 1 3 15.5V13M6 10h8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                )}
                {t(scan.state === 'reading' ? 'sheet.reading'
                  : provider === 'lector' ? (scan.state === 'done' ? 'sheet.readLocalAgain' : 'sheet.readLocal')
                  : scan.state === 'done' ? 'sheet.readAgain' : 'sheet.read')}
              </button>
              <p className={`scan-msg is-${scan.state}`} aria-live="polite">
                {t(canScan === false ? 'sheet.readNoScan'
                  : scan.msg || (!front ? 'sheet.readFirst'
                    : provider === 'lector' ? 'sheet.readUsesLector'
                    : provider === 'openrouter' ? 'sheet.readUsesOpenRouter' : 'sheet.readUsesClaude'))}
              </p>
              {candidatos.length ? (
                <div className="candidatos" role="group" aria-label={t('sheet.candidates')}>
                  {candidatos.map((c, i) => (
                    <button key={`${c.isbn || ''}-${i}`} type="button" className="candidato" onClick={() => elegirCandidato(c)}>
                      <span className="candidato-titulo">{c.titulo}</span>
                      <span className="candidato-meta">{[c.autor, c.anio].filter(Boolean).join(' · ')}</span>
                    </button>
                  ))}
                  <button type="button" className="link-btn" onClick={() => { setCandidatos([]); setScan({ state: 'done', msg: 'sheet.readLow' }); }}>
                    {t('sheet.candidatesNone')}
                  </button>
                </div>
              ) : null}
              {readText ? (
                <details className="read-text">
                  <summary>{t('sheet.readText')}</summary>
                  <p>{readText}</p>
                </details>
              ) : null}
            </div>
          ) : null}
          </div>

          <fieldset className="form" disabled={scan.state === 'reading'}>
            <label className="field">
              <span className="field-label">{t('sheet.fTitle')}</span>
              <input ref={titleRef} value={form.title} onChange={set('title')} required autoComplete="off" />
            </label>
            <label className="field">
              <span className="field-label">{t('sheet.fAuthor')}</span>
              <input value={form.author} onChange={set('author')} autoComplete="off" />
            </label>
            <div className="row2">
              <label className="field">
                <span className="field-label">{t('sheet.fPages')}</span>
                <input value={form.pages} onChange={set('pages')} inputMode="numeric" pattern="[0-9]*" placeholder={t('sheet.fPagesPh')} />
              </label>
              <label className="field">
                <span className="field-label">{t('sheet.fIsbn')}</span>
                <span className="isbn-row">
                  <input value={form.isbn} onChange={set('isbn')} inputMode="numeric" autoComplete="off"
                    onKeyDown={(e) => { if (e.key === 'Enter' && canLookup) { e.preventDefault(); searchIsbn(form.isbn); } }} />
                  {canLookup ? (
                    <button type="button" className="btn btn-ghost btn-isbn" disabled={!form.isbn.trim() || isbnLook.state === 'busy'}
                      onClick={() => searchIsbn(form.isbn)} aria-label={t('sheet.isbnSearch')} title={t('sheet.isbnSearch')}>
                      {isbnLook.state === 'busy' ? <span className="spinner" aria-hidden="true" /> : (
                        <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.7" /><path d="m13 13 4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
                      )}
                    </button>
                  ) : null}
                </span>
              </label>
            </div>
            {canLookup && isbnLook.msg ? (
              <p className={`scan-msg isbn-msg is-${isbnLook.state}`} aria-live="polite">
                {t(isbnLook.msg, { source: isbnLook.source })}
              </p>
            ) : null}

            <CategoryPicker
              value={form.categories}
              all={[...categories, ...suggested.filter((c) => !categories.some((a) => a.toLowerCase() === c.toLowerCase()))]}
              suggested={suggested}
              onChange={(v) => setForm((f) => ({ ...f, categories: v }))}
              label={t(suggested.length ? 'cats.suggested' : 'cats.label')}
            />
            <Seg label={t('editor.format')} value={form.format} onChange={set('format')}
              options={Object.keys(FORMATS).map((k) => [k, t(`format.${k}`)])} />
            <Seg label={t('editor.reading')} value={form.readStatus} onChange={set('readStatus')}
              options={Object.entries(READ_STATUS).map(([k, st]) => [k, t(`status.${k}`), st.color])} />

            <label className="field">
              <span className="field-label">{t('sheet.fDesc')}</span>
              <textarea rows={3} value={form.description} onChange={set('description')} maxLength={2000} />
            </label>
            <label className="field">
              <span className="field-label">{t('sheet.fNote')}</span>
              <textarea rows={3} value={form.note} onChange={set('note')} maxLength={1500}
                placeholder={t('sheet.fNotePh')} />
            </label>
          </fieldset>
          </div>
          {err ? <p className="err" role="alert">{err}</p> : null}
        </div>

        <footer className="sheet-foot">
          <button type="button" className="btn btn-ghost" onClick={() => { reset(); onClose(); }}>{t('sheet.cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={saving || scan.state === 'reading'}>
            {t(saving ? 'sheet.saving' : 'sheet.save')}
          </button>
        </footer>
        </>)}
      </form>
      </div>
    </div>
  );
}

function PhotoTile({ label, required, preview, onPick, onDropFile, onClear }) {
  const { t } = useI18n();
  const [over, setOver] = useState(false);
  const principal = useRef(null);
  // Con `capture` se abre la cámara directo. En el computador no hace nada y la app de Claude
  // bloquea la cámara sin avisar: ahí queda un solo botón y el sistema ofrece lo que tenga.
  const camara = useMedia(TACTIL) && !IN_CLAUDE;
  const accion = t(camara ? (preview ? 'sheet.retake' : 'sheet.takePhoto') : (preview ? 'sheet.changePhoto' : 'sheet.choosePhoto'));
  return (
    <div className={`shot ${preview ? 'has' : ''} ${over ? 'over' : ''}`} role="group" aria-label={label}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onDropFile(e.dataTransfer.files?.[0]); }}
    >
      <span className="shot-cap">{label}{required ? null : <small>{t('sheet.optional')}</small>}</span>
      {/* La casilla también abre el selector; el teclado y los lectores de pantalla usan los botones */}
      <label className="shot-pick">
        <input type="file" accept="image/*" onChange={onPick} tabIndex={-1} aria-hidden="true" />
        {preview ? (
          <img src={preview.dataUrl} alt={t('sheet.selected', { label })} />
        ) : (
          <span className="shot-empty"><CameraIcon size={36} /></span>
        )}
      </label>
      <div className="shot-actions">
        <label className={`btn shot-btn ${preview ? 'btn-ghost' : required ? 'btn-primary' : 'btn-scan'}`}>
          <input ref={principal} type="file" accept="image/*" capture={camara ? 'environment' : undefined} onChange={onPick}
            aria-label={`${accion}: ${label}`} />
          <CameraIcon size={20} />
          {accion}
        </label>
        {preview ? (
          <button type="button" className="btn btn-ghost shot-btn" aria-label={`${t('sheet.remove')}: ${label}`}
            onClick={() => { onClear(); principal.current?.focus(); }}>
            {t('sheet.remove')}
          </button>
        ) : camara ? (
          <label className="btn btn-ghost shot-btn">
            <input type="file" accept="image/*" onChange={onPick} aria-label={`${t('sheet.gallery')}: ${label}`} />
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4.5" width="16" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.7" /><path d="m4.5 16.5 4.5-4.5 4 4 2.5-2.5 4 4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><circle cx="15" cy="9" r="1.4" fill="currentColor" /></svg>
            {t('sheet.gallery')}
          </label>
        ) : null}
      </div>
    </div>
  );
}

function CameraIcon({ size }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.2-2h6.6L16.5 7h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" fill="none" stroke="currentColor" strokeWidth="1.6" /><circle cx="12" cy="12.5" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
  );
}

function Seg({ label, value, options, onChange }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="seg" role="radiogroup" aria-label={label}>
        {options.map(([k, text, color]) => (
          <button key={k} type="button" role="radio" aria-checked={value === k}
            className={value === k ? 'on' : ''}
            style={value === k && color ? { background: color, color: '#1a140d' } : undefined}
            onClick={() => onChange(k)}>{text}</button>
        ))}
      </div>
    </div>
  );
}

/** Opciones de recorte para renderImage: primero el cuadrilátero de OpenCV, si no la caja de la IA. */
function cropOf(photo, useCrop, base) {
  if (!useCrop) return base;
  if (photo.quad) return { ...base, quad: photo.quad };
  return { ...base, box: photo.box };
}

/** Proporción ancho/alto de una imagen (data URL); null si no se puede abrir. */
function imageAspect(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : null);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
