// Medidas del estante, compartidas por la estantería 3D y el modo «Mover libros».
import { useEffect, useLayoutEffect, useState } from 'react';
import { clamp } from './geometry.js';

export const PLANK = 16; // canto de la tabla
export const ROW_PAD = 14; // aire entre el borde de la tabla y los libros
export const ROW_GAP = 64; // entre una tabla y los libros de la fila de abajo

/** [ancho disponible, ancho del cuadro de información], al día cuando cambian. */
export function useShelfWidth(scrollerRef, measureRef) {
  const [size, setSize] = useState([390, 346]);
  useLayoutEffect(() => {
    const el = scrollerRef.current, m = measureRef.current;
    if (!el || !m) return undefined;
    const measure = () => setSize((cur) => (cur[0] === el.clientWidth && cur[1] === m.clientWidth ? cur : [el.clientWidth, m.clientWidth]));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(m);
    return () => ro.disconnect();
  }, []);
  return size;
}

export function shelfSize(viewW, panelW, bajita, fixedWidth) {
  // Ancho de portada según el contenedor: celular, computador y monitores grandes.
  // En un celular acostado manda el alto: libros pequeños para que se vea la fila completa.
  const coverWidth = fixedWidth || (bajita ? 100 : Math.round(clamp(viewW * 0.36, 118, Math.max(180, viewW * 0.145))));
  const depth = coverWidth + 22;
  // En monitores grandes el punto de vista se aleja: así los libros de las orillas no se ven de lado
  const perspective = Math.max(1100, viewW);
  // El canto de la tabla está más cerca y se ve más grande: se compensa para que calce con el cuadro
  const shelfW = Math.round(panelW * (1 - depth / 2 / perspective));
  return { coverWidth, depth, perspective, shelfW, scale: panelW / shelfW };
}

export function useReducedMotion() {
  const [r, setR] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return undefined;
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setR(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return r;
}
