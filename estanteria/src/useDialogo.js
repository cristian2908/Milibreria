import { useEffect } from 'react';

const ENFOCABLES = 'a[href], button, input, select, textarea, summary, [tabindex]';
const alcanzables = (caja) => [...caja.querySelectorAll(ENFOCABLES)]
  .filter((el) => !el.disabled && el.tabIndex >= 0 && !el.closest('fieldset:disabled') && el.getClientRects().length);

/**
 * Teclado de una ventana modal: al abrir lleva el foco adentro, Tab y Mayús+Tab dan la vuelta
 * sin salir a la página tapada, y al cerrar el foco vuelve al control que la abrió.
 */
export function useDialogo(caja, abierto = true) {
  useEffect(() => {
    if (!abierto) return undefined;
    const previo = document.activeElement;
    const primero = caja.current?.querySelector('input:not([type=file]), select, button:not(.icon-btn), textarea');
    (primero || caja.current)?.focus();
    const tecla = (e) => {
      if (e.key !== 'Tab' || !caja.current) return;
      const lista = alcanzables(caja.current);
      if (!lista.length) { e.preventDefault(); caja.current.focus(); return; }
      const ultimo = lista[lista.length - 1], actual = document.activeElement;
      const adentro = caja.current.contains(actual) && actual !== caja.current;
      if (e.shiftKey ? !adentro || actual === lista[0] : !adentro || actual === ultimo) {
        e.preventDefault();
        (e.shiftKey ? ultimo : lista[0]).focus();
      }
    };
    document.addEventListener('keydown', tecla);
    return () => { document.removeEventListener('keydown', tecla); previo?.focus?.(); };
  }, [abierto, caja]);
}
