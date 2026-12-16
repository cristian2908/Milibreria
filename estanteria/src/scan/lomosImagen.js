// Recorte de cada lomo de la foto del estante, con sus colores originales (navegador).
import { imageDataOf } from './image.js';
import { refineSpineBox, spineColors, whiteGains, applyGains, toHex } from './lomos.js';

/** Píxeles de la foto (hasta 2400 px) y el balance de blancos de la foto completa. */
export function prepararEstante(img) {
  return { full: imageDataOf(img, 2400), gains: whiteGains(imageDataOf(img, 800)) };
}

/**
 * Recorta un lomo (caja 0–1 de la IA, con los bordes ajustados a la foto) y
 * devuelve la imagen de pie (alto ≤ 800 px) con su color de fondo y de título.
 */
export async function recortarLomo({ full, gains }, caja, { maxAlto = 800, quality = 0.84 } = {}) {
  const W = full.width, H = full.height;
  const box = refineSpineBox(full, caja);
  const sx = Math.max(0, Math.round(box.x * W)), sy = Math.max(0, Math.round(box.y * H));
  const sw = Math.max(2, Math.min(W - sx, Math.round(box.w * W)));
  const sh = Math.max(2, Math.min(H - sy, Math.round(box.h * H)));

  const crop = new ImageData(sw, sh);
  for (let y = 0; y < sh; y++) {
    const src = ((sy + y) * W + sx) * 4;
    crop.data.set(full.data.subarray(src, src + sw * 4), y * sw * 4);
  }
  applyGains(crop, gains);
  const { fondo, tinta } = spineColors(crop);

  const tmp = document.createElement('canvas');
  tmp.width = sw; tmp.height = sh;
  tmp.getContext('2d').putImageData(crop, 0, 0);

  // Libro acostado: se gira para dejar el lomo de pie, como en el estante
  const acostado = sw > sh;
  const largo = acostado ? sw : sh, corto = acostado ? sh : sw;
  const k = Math.min(1, maxAlto / largo);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(corto * k));
  out.height = Math.max(1, Math.round(largo * k));
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  if (acostado) {
    ctx.translate(0, out.height);
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(tmp, 0, 0, out.height, out.width);
  } else {
    ctx.drawImage(tmp, 0, 0, out.width, out.height);
  }
  const dataUrl = out.toDataURL('image/jpeg', quality);
  const blob = await new Promise((r) => out.toBlob(r, 'image/jpeg', quality));
  return {
    dataUrl, blob, aspect: out.width / out.height, box,
    spineColor: toHex(fondo), spineInk: toHex(tinta),
  };
}

/** Título comparable (sin tildes, mayúsculas ni signos) para detectar repetidos. */
export function tituloClave(t) {
  return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9ñ]+/g, ' ').trim();
}
