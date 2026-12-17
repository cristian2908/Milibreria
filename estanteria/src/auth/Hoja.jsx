import { useEffect, useId, useRef } from 'react';
import { useI18n } from '../i18n.jsx';

/** Hoja inferior (mismo estilo que «Agregar libro»): Esc o tocar afuera la cierran y el foco vuelve. */
export default function Hoja({ titulo, onClose, children, pie, onSubmit, className = '' }) {
  const { t } = useI18n();
  const id = useId();
  const caja = useRef(null);
  const cerrar = useRef(onClose);
  cerrar.current = onClose;

  useEffect(() => {
    const previo = document.activeElement;
    const primero = caja.current?.querySelector('input, select, button:not(.icon-btn), textarea');
    (primero || caja.current)?.focus();
    const tecla = (e) => { if (e.key === 'Escape') { e.stopPropagation(); cerrar.current(); } };
    document.addEventListener('keydown', tecla);
    return () => { document.removeEventListener('keydown', tecla); previo?.focus?.(); };
  }, []);

  // <form> no admite role="dialog": el diálogo es un <div>; si hay formulario, va adentro
  const Contenedor = onSubmit ? 'form' : 'div';
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={caja} className={`sheet ${className}`} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
      <Contenedor className="sheet-form" onSubmit={onSubmit} noValidate={onSubmit ? true : undefined}>
        <header className="sheet-head">
          <h2 id={`${id}-t`}>{titulo}</h2>
          <button type="button" className="icon-btn" aria-label={t('sheet.close')} onClick={onClose}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4l10 10M14 4 4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </header>
        <div className="sheet-body"><div className="form">{children}</div></div>
        {pie ? <footer className="sheet-foot">{pie}</footer> : null}
      </Contenedor>
      </div>
    </div>
  );
}
