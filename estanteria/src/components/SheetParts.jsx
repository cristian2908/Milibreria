// Piezas compartidas por las hojas de agregar libros (AddBookSheet, ShelfScan).
import { useState } from 'react';
import { useI18n } from '../i18n.jsx';

export function PhotoTile({ label, required, preview, onPick, onDropFile, onClear }) {
  const { t } = useI18n();
  const [over, setOver] = useState(false);
  return (
    <div className={`shot ${preview ? 'has' : ''} ${over ? 'over' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onDropFile(e.dataTransfer.files?.[0]); }}
    >
      {/* Sin `capture`: el sistema ofrece Cámara y Galería. Con `capture` la app de Claude bloquea la cámara sin avisar. */}
      <label className="shot-pick">
        <input type="file" accept="image/*" onChange={onPick} aria-label={t('sheet.pickAria', { label })} />
        {preview ? (
          <img src={preview.dataUrl} alt={t('sheet.selected', { label })} />
        ) : (
          <span className="shot-empty">
            <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.2-2h6.6L16.5 7h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" fill="none" stroke="currentColor" strokeWidth="1.5" /><circle cx="12" cy="12.5" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
            <span>{label}{required ? '' : t('sheet.optional')}</span>
            <span className="shot-sub">{t('sheet.cameraOrGallery')}</span>
          </span>
        )}
      </label>
      <span className="shot-cap">
        {label}
        {preview ? <button type="button" className="link" onClick={onClear}>{t('sheet.remove')}</button> : (
          <label className="link shot-cam">
            <input type="file" accept="image/*" capture="environment" onChange={onPick} />
            {t('sheet.directCamera')}
          </label>
        )}
      </span>
    </div>
  );
}

export function Seg({ label, value, options, onChange }) {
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
