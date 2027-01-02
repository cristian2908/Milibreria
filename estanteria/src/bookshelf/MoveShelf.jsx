import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SpineContent, spineBackground } from './Book3D.jsx';
import { css } from './color.js';
import { useCoverInfos } from './useCoverInfo.js';
import { PLANK, ROW_GAP, ROW_PAD, shelfSize, useReducedMotion, useShelfWidth } from './size.js';
import { layoutRows } from './geometry.js';
import { BAJITA, useMedia } from '../useMedia.js';
import { useI18n } from '../i18n.jsx';
import './bookshelf.css';

const TOP = 28; // aire sobre la primera fila
const MIN_MOVE = 5; // menos que esto es un toque, no un arrastre

/**
 * Modo «Mover libros»: los lomos de frente, para cambiarlos de lugar arrastrando con el ratón
 * o el dedo, o eligiendo uno y usando las flechas (también con el teclado). Nada se guarda
 * hasta pulsar «Guardar orden».
 *
 * props:
 *  - books: todos los libros del estante, en su orden actual
 *  - onSave: async (ids) => void   si falla, el mensaje se muestra y el orden no se pierde
 *  - onCancel: () => void
 */
export default function MoveShelf({ books, onSave, onCancel }) {
  const { t } = useI18n();
  const scrollerRef = useRef(null);
  const measureRef = useRef(null);
  const stageRef = useRef(null);
  const [viewW, panelW] = useShelfWidth(scrollerRef, measureRef);
  const bajita = useMedia(BAJITA);
  const reducedMotion = useReducedMotion();
  const infos = useCoverInfos(books);
  const [order, setOrder] = useState(() => books.map((b) => b.id));
  const [sel, setSel] = useState(null);
  const [drag, setDrag] = useState(null); // { id, x, y } en coordenadas del estante
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const gesture = useRef(null);
  const justDragged = useRef(false);

  // Si la lista cambia desde otro equipo: se quita lo borrado y lo nuevo entra al final
  useEffect(() => {
    setOrder((cur) => {
      const ids = new Set(books.map((b) => b.id));
      const kept = cur.filter((id) => ids.has(id));
      const seen = new Set(kept);
      const added = books.filter((b) => !seen.has(b.id)).map((b) => b.id);
      return added.length || kept.length !== cur.length ? [...kept, ...added] : cur;
    });
  }, [books]);

  const { coverWidth, shelfW, scale } = shelfSize(viewW, panelW, bajita);
  const bookById = useMemo(
    () => new Map(books.map((b) => [b.id, { ...b, aspect: infos[b.id]?.aspect || b.aspect, spineAspect: infos[b.id]?.spineAspect || null }])),
    [books, infos]
  );
  // Mismas filas que la estantería normal; `scale` iguala el tamaño con que se ven allá los lomos
  const place = useCallback((ids) => {
    const { rows, maxHeight } = layoutRows(ids.map((id) => bookById.get(id)).filter(Boolean), coverWidth, shelfW - ROW_PAD * 2);
    const tall = Math.round(maxHeight * scale);
    const step = tall + PLANK + ROW_GAP;
    const slots = new Map();
    for (const s of rows.flat()) {
      const h = Math.round(s.height * scale);
      slots.set(s.id, { row: s.row, x: (ROW_PAD + s.x) * scale, y: TOP + s.row * step + tall - h, w: s.width * scale, h });
    }
    return { slots, rows: rows.length, tall, step };
  }, [bookById, coverWidth, shelfW, scale]);
  const layout = useMemo(() => place(order), [place, order]);

  /** Lleva el libro arrastrado a donde está el puntero y abre el hueco en su nuevo lugar. */
  const follow = useCallback(() => {
    const g = gesture.current;
    const r = stageRef.current?.getBoundingClientRect();
    if (!g?.on || !r) return;
    const x = g.cx - r.left, y = g.cy - r.top;
    setDrag({ id: g.id, x: x - g.ox, y: y - g.oy });
    setOrder((cur) => {
      const rest = cur.filter((id) => id !== g.id);
      if (!rest.length) return cur;
      const L = place(rest);
      const row = Math.max(0, Math.min(L.rows - 1, Math.floor((y - TOP + ROW_GAP / 2) / L.step)));
      let at = 0;
      for (const id of rest) {
        const s = L.slots.get(id);
        if (!s || s.row > row || (s.row === row && s.x + s.w / 2 >= x)) break;
        at++;
      }
      if (cur[at] === g.id) return cur;
      rest.splice(at, 0, g.id);
      return rest;
    });
  }, [place]);

  // Cerca del borde de la pantalla la página se desplaza sola, para llegar a otras filas
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return undefined;
    let raf = 0;
    const loop = () => {
      const g = gesture.current;
      if (g?.on) {
        const up = 80 - g.cy, down = g.cy - (window.innerHeight - 170);
        const by = up > 0 ? -Math.min(14, up / 5) : down > 0 ? Math.min(14, down / 5) : 0;
        const before = window.scrollY;
        if (by) window.scrollBy(0, by);
        if (window.scrollY !== before) follow();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [dragging, follow]);

  const down = (id) => (e) => {
    if (saving || gesture.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const r = stageRef.current.getBoundingClientRect();
    const s = layout.slots.get(id);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* el puntero ya se soltó */ }
    gesture.current = {
      id, pointer: e.pointerId, on: false, before: order,
      sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY,
      ox: e.clientX - r.left - s.x, oy: e.clientY - r.top - s.y,
    };
  };
  const move = (e) => {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    g.cx = e.clientX; g.cy = e.clientY;
    if (!g.on) {
      if (Math.hypot(g.cx - g.sx, g.cy - g.sy) < MIN_MOVE) return;
      g.on = true;
      setSel(g.id); setErr('');
    }
    follow();
  };
  const finish = useCallback((keep) => {
    const g = gesture.current;
    gesture.current = null;
    setDrag(null);
    if (!g?.on) return;
    if (!keep) setOrder(g.before);
    justDragged.current = true; // el clic que llega al soltar no cuenta como toque
    setTimeout(() => { justDragged.current = false; }, 0);
  }, []);
  const end = (keep) => (e) => { if (gesture.current?.pointer === e.pointerId) finish(keep); };

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && gesture.current) finish(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finish]);

  const nudge = (id, to) => {
    if (saving || gesture.current) return;
    setSel(id); setErr('');
    setOrder((cur) => {
      const i = cur.indexOf(id);
      const j = Math.max(0, Math.min(cur.length - 1, to(i, cur.length)));
      if (i < 0 || i === j) return cur;
      const next = cur.filter((x) => x !== id);
      next.splice(j, 0, id);
      return next;
    });
  };
  const KEYS = { ArrowLeft: (i) => i - 1, ArrowRight: (i) => i + 1, Home: () => 0, End: (_, n) => n - 1 };

  const save = async () => {
    setSaving(true); setErr('');
    try { await onSave(order); } catch { setErr(t('move.fail')); setSaving(false); }
  };

  // Con el teclado o las flechas, que el libro elegido siempre quede a la vista
  const pos = sel ? order.indexOf(sel) : -1;
  useLayoutEffect(() => {
    if (pos < 0 || gesture.current) return;
    const s = layout.slots.get(sel);
    const r = stageRef.current.getBoundingClientRect();
    const top = r.top + s.y, bottom = top + s.h;
    const by = top < 12 ? top - 12 : bottom > window.innerHeight - 170 ? bottom - window.innerHeight + 170 : 0;
    if (by) window.scrollBy({ top: by, behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [sel, pos]);

  const book = sel ? bookById.get(sel) : null;
  const hole = drag ? layout.slots.get(drag.id) : null;
  const arrow = (d, label, to, off) => (
    <button type="button" className="icon-btn mv-arrow" aria-label={label} disabled={!book || off || saving} onClick={() => nudge(sel, to)}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  );

  return (
    <>
      <div className="mv-scroller" ref={scrollerRef}>
        <div className="bs-measure" ref={measureRef} />
        <div
          className={`mv-stage ${drag ? 'is-dragging' : ''}`} ref={stageRef} role="group" aria-label={t('move.aria')}
          style={{ width: panelW, height: TOP + layout.rows * layout.step }}
        >
          {Array.from({ length: layout.rows }, (_, i) => (
            <div key={i} aria-hidden="true">
              <div className="mv-wall" style={{ top: TOP + i * layout.step - 14, height: layout.tall + 14 }} />
              <div className="bs-plank-front" style={{ top: TOP + i * layout.step + layout.tall, height: PLANK }} />
            </div>
          ))}
          {hole ? <div className="mv-hole" aria-hidden="true" style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }} /> : null}
          {books.map((b) => {
            const s = layout.slots.get(b.id);
            if (!s) return null;
            const held = drag?.id === b.id;
            const info = infos[b.id];
            return (
              <button
                key={b.id} type="button" data-move={b.id}
                className={`mv-book bs-spine${b.spine ? ' bs-spine-photo' : ''}${held ? ' is-held' : ''}${sel === b.id ? ' is-sel' : ''}`}
                aria-pressed={sel === b.id}
                aria-label={t('move.book', { title: b.title, n: order.indexOf(b.id) + 1, total: order.length })}
                onPointerDown={down(b.id)} onPointerMove={move} onPointerUp={end(true)} onPointerCancel={end(false)}
                onContextMenu={(e) => e.preventDefault()}
                onClick={() => { if (!justDragged.current) setSel((cur) => (cur === b.id ? null : b.id)); }}
                onKeyDown={(e) => { if (KEYS[e.key]) { e.preventDefault(); nudge(b.id, KEYS[e.key]); } }}
                style={{
                  width: s.w, height: s.h, color: css(info.text), background: spineBackground(b, info.spine),
                  transform: `translate(${held ? drag.x : s.x}px, ${held ? drag.y - 8 : s.y}px)`,
                  transition: held || reducedMotion ? 'none' : undefined,
                  '--badge-bg': css(info.spine, 0.9),
                }}
              >
                <SpineContent book={b} info={info} width={s.w} />
              </button>
            );
          })}
        </div>
      </div>

      <section className="mv-bar" aria-label={t('move.title')}>
        <div className="mv-row">
          <p className="mv-name">
            {book ? book.title : t('move.pick')}
            <small aria-live="polite">{book ? t('move.place', { n: pos + 1, total: order.length }) : t('move.hint')}</small>
          </p>
          {arrow('M11 4 6 9l5 5', t('move.left'), KEYS.ArrowLeft, pos === 0)}
          {arrow('m7 4 5 5-5 5', t('move.right'), KEYS.ArrowRight, pos === order.length - 1)}
        </div>
        {err ? <p className="err" role="alert">{err}</p> : null}
        <div className="mv-row">
          <button type="button" className="btn btn-ghost" disabled={saving} onClick={onCancel}>{t('sheet.cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{t(saving ? 'sheet.saving' : 'move.save')}</button>
        </div>
      </section>
    </>
  );
}
