import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Book3D from './Book3D.jsx';
import { useCoverInfos } from './useCoverInfo.js';
import { layoutRows, clamp } from './geometry.js';
import { BAJITA, useMedia } from '../useMedia.js';
import './bookshelf.css';

const PLANK = 16; // canto de la tabla
const ROW_PAD = 14; // aire entre el borde de la tabla y los libros
const ROW_GAP = 64; // entre una tabla y los libros de la fila de abajo

function useReducedMotion() {
  const [r, setR] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setR(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return r;
}

/**
 * Estantería 3D interactiva. Cada tabla mide lo mismo que el cuadro de información;
 * los libros que no caben pasan a una fila nueva debajo.
 *
 * props:
 *  - books: [{ id, title, author, cover, pages, description, spineColor?, aspect?,
 *             format?: 'fisico'|'virtual', readStatus?: 'pendiente'|'leyendo'|'leido', note? }]
 *  - onSelectionChange?: ({ id, face }) => void   face: 'front' | 'inside' | 'back' | null
 *  - coverWidth?: ancho de portada fijo; si se omite se adapta al contenedor
 *  - reveal?: { id, n } — lleva la página hasta la fila de ese libro y lo saca (p. ej. al agregarlo)
 *  - goto?: { face, n } — cambia la vista del libro abierto: 'front' | 'inside' | 'back' | null
 */
export default function Bookshelf({ books, onSelectionChange, coverWidth: fixedWidth, reveal, goto }) {
  const scrollerRef = useRef(null);
  const measureRef = useRef(null);
  const [viewW, setViewW] = useState(390); // ancho disponible
  const [panelW, setPanelW] = useState(346); // ancho del cuadro de información
  const [sel, setSel] = useState(null); // { id, face }
  const reducedMotion = useReducedMotion();
  const bajita = useMedia(BAJITA);
  const infos = useCoverInfos(books);

  useLayoutEffect(() => {
    const el = scrollerRef.current, m = measureRef.current;
    if (!el || !m) return;
    const measure = () => { setViewW(el.clientWidth); setPanelW(m.clientWidth); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(m);
    return () => ro.disconnect();
  }, []);

  // Ancho de portada según el contenedor: celular, computador y monitores grandes.
  // En un celular acostado manda el alto: libros pequeños para que se vea la fila completa.
  const coverWidth = fixedWidth || (bajita ? 100 : Math.round(clamp(viewW * 0.36, 118, Math.max(180, viewW * 0.145))));
  const depth = coverWidth + 22;
  // En monitores grandes el punto de vista se aleja: así los libros de las orillas no se ven de lado
  const perspective = Math.max(1100, viewW);
  // El canto de la tabla está más cerca y se ve más grande: se compensa para que calce con el cuadro
  const shelfW = Math.round(panelW * (1 - depth / 2 / perspective));

  const withAspect = useMemo(
    () => books.map((b) => ({ ...b, aspect: infos[b.id]?.aspect || b.aspect, spineAspect: infos[b.id]?.spineAspect || null })),
    [books, infos]
  );
  const { rows, maxHeight } = useMemo(
    () => layoutRows(withAspect, coverWidth, shelfW - ROW_PAD * 2),
    [withAspect, coverWidth, shelfW]
  );
  const slotById = useMemo(() => Object.fromEntries(rows.flat().map((s) => [s.id, s])), [rows]);
  const bookById = useMemo(() => Object.fromEntries(withAspect.map((b) => [b.id, b])), [withAspect]);

  const shelfX = (viewW - shelfW) / 2;
  const padTop = Math.round(maxHeight * 0.62);
  const padBottom = 34;
  const rowStep = maxHeight + PLANK + ROW_GAP;
  const totalH = padTop + rowStep * rows.length - ROW_GAP + padBottom;

  const pullZ = Math.round(coverWidth * 0.72);
  const frontZ = Math.round(coverWidth * 1.25);
  const lift = Math.round(maxHeight * 0.2);
  // Abierto ocupa dos anchos: acercarlo solo hasta que la doble página quepa en pantalla
  const maxScale = (viewW * 0.94) / (coverWidth * 2);
  const openZ = Math.round(clamp(perspective * (1 - 1 / Math.max(maxScale, 0.5)), -coverWidth, frontZ * 1.15));

  // Cuánto se corre cada libro para quedar centrado al abrirse
  const dxFor = (s) => Math.round(viewW / 2 - (shelfX + ROW_PAD + s.x + s.width / 2));

  const activate = useCallback((id) => {
    setSel((cur) => {
      if (!cur || cur.id !== id) return { id, face: 'front' };
      if (cur.face === 'front') return { ...cur, face: 'inside' };
      if (cur.face === 'inside') return { ...cur, face: 'back' };
      return null;
    });
  }, []);

  const close = useCallback(() => setSel(null), []);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  // Al cambiar el ancho, un libro puede pasar de fila y volver a montarse: conserva el foco del teclado
  const focusedId = useRef(null);
  useLayoutEffect(() => {
    if (focusedId.current == null || document.activeElement !== document.body) return;
    const el = [...scrollerRef.current.querySelectorAll('[data-book]')].find((n) => n.dataset.book === focusedId.current);
    if (el) el.focus({ preventScroll: true });
    else focusedId.current = null;
  }, [rows]);

  // Mostrar un libro desde fuera (recién agregado): llevar la página a su fila y sacarlo
  const revealed = useRef(0);
  const revealReady = !!(reveal?.id && slotById[reveal.id]);
  useEffect(() => {
    if (!revealReady || revealed.current === reveal.n) return;
    const sc = scrollerRef.current;
    if (!sc) return;
    revealed.current = reveal.n;
    setSel(null);
    const middle = padTop + slotById[reveal.id].row * rowStep + maxHeight / 2;
    window.scrollTo({
      top: Math.max(0, sc.getBoundingClientRect().top + window.scrollY + middle - window.innerHeight / 2),
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
    const t = setTimeout(() => setSel({ id: reveal.id, face: 'front' }), reducedMotion ? 0 : 650);
    return () => clearTimeout(t);
  }, [reveal?.n, revealReady]);

  // Cambiar de vista desde fuera (botones del panel)
  useEffect(() => {
    if (!goto?.n) return;
    setSel((cur) => (!cur ? cur : goto.face ? { ...cur, face: goto.face } : null));
  }, [goto?.n]);

  // Si un filtro saca del estante el libro abierto, se cierra la selección
  useEffect(() => {
    if (sel && !books.some((b) => b.id === sel.id)) setSel(null);
  }, [books, sel]);

  useEffect(() => {
    onSelectionChange?.({ id: sel?.id || null, face: sel?.face || null });
  }, [sel?.id, sel?.face]);

  const openRow = sel ? slotById[sel.id]?.row : undefined;

  return (
    <div
      className={`bs-scroller ${sel ? 'has-open' : ''}`}
      ref={scrollerRef}
      onClick={close}
      onFocus={(e) => { focusedId.current = e.target.dataset.book ?? null; }}
      onBlur={() => { focusedId.current = null; }}
      style={{ height: totalH }}
    >
      <div className="bs-measure" ref={measureRef} />
      {rows.map((row, i) => (
        <div
          key={i}
          className="bs-stage"
          style={{
            top: i * rowStep,
            width: viewW,
            height: padTop + maxHeight + PLANK,
            perspective: `${perspective}px`,
            perspectiveOrigin: `50% ${padTop + maxHeight * 0.45}px`,
            // la fila del libro abierto va encima, y sigue encima mientras el libro vuelve a su sitio
            zIndex: openRow === i ? rows.length : i,
            transition: sel ? 'none' : 'z-index 0s 1.8s',
          }}
        >
          <div className="bs-shelf" style={{ left: shelfX, top: padTop, width: shelfW, height: maxHeight }}>
            <div className="bs-wall" style={{ transform: `translateZ(${-depth / 2}px)` }} />
            <div
              className="bs-plank-top"
              style={{ height: depth, top: maxHeight, transform: `translateZ(${-depth / 2}px) rotateX(90deg)` }}
            />
            <div className="bs-plank-front" style={{ top: maxHeight, height: PLANK, transform: `translateZ(${depth / 2}px)` }} />

            <div className="bs-row" style={{ left: ROW_PAD, width: shelfW - ROW_PAD * 2, height: maxHeight }}>
              {row.map((slot) => {
                const open = sel?.id === slot.id;
                return (
                  <Book3D
                    key={slot.id}
                    book={bookById[slot.id]}
                    info={infos[slot.id]}
                    slot={slot}
                    coverWidth={coverWidth}
                    target={open ? sel.face : 'shelf'}
                    dx={open ? dxFor(slot) : 0}
                    lift={lift}
                    pullZ={pullZ}
                    frontZ={frontZ}
                    openZ={openZ}
                    onActivate={activate}
                    reducedMotion={reducedMotion}
                  />
                );
              })}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
