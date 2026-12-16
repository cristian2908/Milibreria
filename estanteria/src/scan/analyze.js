// Lee título, autor, descripción y recorte a partir de las fotos.
// 1) Dentro de un artifact de Claude: capacidad `sample` con imágenes.
// 2) En tu servidor: POST /api/libros/analizar (la API usa OpenRouter gratis o Claude).
import { buildScanPrompt, parseScan, buildShelfPrompt, parseShelf } from './prompt.js';

import { avisarSiVencida } from '../auth/session.js';
const API = import.meta.env.VITE_API_URL || '/api';
let samplePromise = null;

function getSample() {
  if (!samplePromise) {
    samplePromise = (async () => {
      if (typeof window === 'undefined' || !window.claude?.use) return null;
      try {
        const sample = await window.claude.use('sample');
        if (!sample) return null;
        const limits = await sample.limits?.().catch(() => null);
        return limits && !limits.images ? null : sample;
      } catch { return null; }
    })();
  }
  return samplePromise;
}

/** ¿Hay lectura automática disponible en esta vista? */
export async function scanAvailable(source) {
  if (source === 'api') return true;
  return !!(await getSample());
}

/** Disponibilidad y proveedor: { available, provider: 'claude' | 'openrouter' | null } */
export async function scanInfo(source, token) {
  if (source !== 'api') return { available: !!(await getSample()), provider: 'claude' };
  try {
    const r = await fetch(`${API}/libros/analizar/estado`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!r.ok) return { available: true, provider: null }; // API sin la ruta de estado: se intenta igual
    const j = await r.json();
    return { available: !!j.disponible, provider: j.proveedores?.[0] === 'openrouter' ? 'openrouter' : 'claude' };
  } catch { return { available: true, provider: null }; }
}

/**
 * front/back: { blob, dataUrl } de la foto completa (ya reducida).
 * Devuelve el objeto del prompt (titulo, autor, descripcion, recortes...).
 */
export async function analyzeCovers({ front, back }, { source, token, signal, categories = [], lang = 'es' } = {}) {
  if (source !== 'api') {
    const sample = await getSample();
    if (!sample) throw Object.assign(new Error('Lectura automática no disponible'), { code: 'unavailable' });
    const images = [front.blob, back?.blob].filter(Boolean);
    const res = await sample(buildScanPrompt(categories, images.length === 2, lang), {
      images, modelTier: 'default', signal, cache: false,
    });
    return parseScan(res.text);
  }

  const r = await fetch(`${API}/libros/analizar`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ portada: front.dataUrl, contraportada: back?.dataUrl || null, categorias: categories, idioma: lang }),
  });
  if (!r.ok) {
    avisarSiVencida(r);
    const code = r.status === 429 ? 'rate_limited' : r.status === 503 ? 'unavailable' : 'failed';
    throw Object.assign(new Error(`API ${r.status}`), { code });
  }
  return parseScan(await r.json());
}

/**
 * Foto de un estante: devuelve un elemento por lomo leído
 * [{ titulo, autor, editorial, caja (0–1), categorias, confianza }].
 */
export async function analyzeShelf(photo, { source, token, signal, categories = [], lang = 'es' } = {}) {
  if (source !== 'api') {
    const sample = await getSample();
    if (!sample) throw Object.assign(new Error('Lectura automática no disponible'), { code: 'unavailable' });
    const res = await sample(buildShelfPrompt(categories), { images: [photo.blob], modelTier: 'default', signal, cache: false });
    return parseShelf(res.text);
  }
  const r = await fetch(`${API}/libros/analizar`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ modo: 'lomos', portada: photo.dataUrl, categorias: categories, idioma: lang }),
  });
  if (!r.ok) {
    avisarSiVencida(r);
    const code = r.status === 429 ? 'rate_limited' : r.status === 503 ? 'unavailable' : 'failed';
    throw Object.assign(new Error(`API ${r.status}`), { code });
  }
  return parseShelf(await r.json());
}
