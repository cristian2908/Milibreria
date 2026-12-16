// Rutas nuevas para agregar libros con fotos.
// Montar en api/index.js, DESPUÉS de definir `app`, `pool` y el middleware de auth:
//
//   require('./estanteria-routes')(app, pool, { auth: verificarToken, puedeEditar });
//
// Variables de entorno (.env) — basta con UNA de las dos claves:
//   OPENROUTER_API_KEY=sk-or-...        lectura GRATIS con modelos ":free" de OpenRouter
//                                       (límite: 20 por minuto y 50 por día; 1000/día si
//                                       alguna vez compraste ≥ 10 USD de créditos)
//   OPENROUTER_MODELS=amazon/nova-2-lite-v1:free,openrouter/free   (opcional, en orden)
//   ANTHROPIC_API_KEY=sk-ant-...        lectura con Claude (de pago)
//   ANTHROPIC_MODEL=claude-sonnet-5-5   (opcional)
//   IA_PROVEEDOR=auto | openrouter | anthropic   (auto: OpenRouter primero si hay clave,
//                                       y si falla, Claude si hay clave)
//   PORTADAS_DIR=/app/portadas          (volumen compartido con Nginx)
//   PORTADAS_URL=/portadas              (ruta pública)
//
// Sin dependencias nuevas: usa fetch de Node 20 y fs.

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const PORTADAS_DIR = process.env.PORTADAS_DIR || path.join(__dirname, 'portadas');
const PORTADAS_URL = (process.env.PORTADAS_URL || '/portadas').replace(/\/$/, '');
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
// Idea tomada de github.com/ceodaniyal/free-llm-image-to-text: OCR con modelos de visión
// gratuitos de OpenRouter (por defecto el mismo que usa ese proyecto).
const OPENROUTER_MODELS = (process.env.OPENROUTER_MODELS || 'amazon/nova-2-lite-v1:free,openrouter/free')
  .split(',').map((m) => m.trim()).filter(Boolean);
const MAX_IMG_BYTES = 4 * 1024 * 1024;

/** Categorías → arreglo de texto para la columna TEXT[] `categorias` (pg lo convierte solo) */
function limpiarCategorias(v) {
  if (!Array.isArray(v)) return [];
  const seen = new Set();
  return v.filter((c) => typeof c === 'string').map((c) => c.replace(/\s+/g, ' ').trim().slice(0, 40))
    .filter((c) => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase()))
    .slice(0, 12);
}

/** Valida la lista de notas del interior → JSON para la columna JSONB `notas` */
function limpiarNotas(v) {
  if (!Array.isArray(v)) return '[]';
  const out = v.slice(0, 200)
    .filter((n) => n && String(n.text || '').trim())
    .map((n) => ({
      id: String(n.id || crypto.randomBytes(4).toString('hex')).slice(0, 24),
      text: String(n.text).trim().slice(0, 800),
      page: n.page ? String(n.page).slice(0, 12) : null,
      date: /^\d{4}-\d{2}-\d{2}/.test(n.date || '') ? String(n.date).slice(0, 10) : null,
    }));
  return JSON.stringify(out);
}

// Copia de estanteria/src/scan/prompt.js — mantener iguales
const SCAN_PROMPT = `Eres el asistente de catalogación de una biblioteca personal.
Recibes la foto de la PORTADA de un libro (imagen 1) y, si existe, la de su CONTRAPORTADA (imagen 2).
Lee lo que está impreso y responde SOLO con un objeto JSON, sin texto adicional, con estas claves:

{
  "titulo": string,
  "subtitulo": string | null,
  "autor": string,                  // autores separados por ", "
  "editorial": string | null,
  "isbn": string | null,            // solo dígitos y X, si se ve (ISBN-13 preferido)
  "paginas": number | null,         // solo si está impreso; no lo inventes
  "idioma": string | null,
  "descripcion": string | null,     // COPIA LITERAL del texto de presentación de la contraportada (el párrafo o los párrafos principales), tal como está impreso: sin resumir, reescribir, traducir ni agregar nada; si pasa de 700 caracteres, corta al final de una frase; si no hay contraportada o no tiene texto legible, null
  "recorte_portada": {"x": n, "y": n, "w": n, "h": n} | null,
  "recorte_contraportada": {"x": n, "y": n, "w": n, "h": n} | null,
  "categorias": string[],          // 1 a 3 categorías de la lista dada; crea una nueva solo si ninguna sirve
  "confianza": "alta" | "media" | "baja",
  "texto_visible": string           // TODO el texto legible de las fotos, en orden de lectura, sin omitir textos pequeños (ISBN, editorial, colección); máx. 2000 caracteres
}

Los recortes son el rectángulo del libro dentro de cada imagen, valores 0–1 desde la esquina superior izquierda.
Reglas: no inventes datos que no se vean ni completes con lo que sepas del libro; usa null. Si la foto ya está recortada al libro, el recorte es {"x":0,"y":0,"w":1,"h":1}.`;

// Copia de estanteria/src/scan/completar.js — mantener iguales
const foldTxt = (x) => String(x ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function respaldadoPorTexto(desc, texto) {
  const palabras = (x) => foldTxt(x).match(/[a-zñ0-9]{4,}/g) || [];
  const d = palabras(desc);
  if (!d.length) return false;
  const t = new Set(palabras(texto));
  return d.filter((w) => t.has(w)).length / d.length >= 0.85;
}
function isbnValido(v) {
  const s = String(v || '').replace(/[^\dXx]/g, '').toUpperCase();
  if (s.length === 13 && /^\d{13}$/.test(s)) {
    const sum = [...s].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
    return sum % 10 === 0 ? s : null;
  }
  if (s.length === 10 && /^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((acc, d, i) => acc + (d === 'X' ? 10 : Number(d)) * (10 - i), 0);
    return sum % 11 === 0 ? s : null;
  }
  return null;
}
function isbnsEnTexto(texto) {
  const out = [];
  const re = /(?:97[89][\s-]?)?(?:\d[\s-]?){9}[\dXx]/g;
  for (const m of String(texto || '').matchAll(re)) {
    const ok = isbnValido(m[0]);
    if (ok && !out.includes(ok)) out.push(ok);
  }
  return out.sort((a, b) => b.length - a.length);
}
function paginasEnTexto(texto) {
  const m = /(\d{2,4})\s*(?:p[áa]ginas|p[áa]gs?\.?|pp\.?|pages)\b/i.exec(String(texto || ''));
  const n = m ? Number(m[1]) : NaN;
  return n >= 10 && n <= 5000 ? n : null;
}
function completarDesdeTexto(r) {
  const out = { ...(r || {}) };
  const texto = typeof out.texto_visible === 'string' ? out.texto_visible.slice(0, 4000) : '';
  out.texto_visible = texto || null;
  out.isbn = isbnValido(out.isbn) || isbnsEnTexto(texto)[0] || null;
  const pag = Number(out.paginas);
  out.paginas = pag >= 10 && pag <= 5000 ? Math.round(pag) : paginasEnTexto(texto);
  for (const k of ['titulo', 'subtitulo', 'autor', 'editorial']) {
    if (typeof out[k] === 'string') out[k] = out[k].replace(/\s+/g, ' ').trim() || null;
  }
  // el resumen solo se acepta si está en el texto de la contraportada (nunca inventado ni redactado)
  if (typeof out.descripcion === 'string' && out.descripcion.trim()) {
    out.descripcion = out.descripcion.replace(/[ \t]+/g, ' ').trim();
    if (!respaldadoPorTexto(out.descripcion, texto)) { out.descripcion = null; out._descripcion_descartada = true; }
  } else out.descripcion = null;
  return out;
}

// Copia de estanteria/src/scan/lomos.js (sin recorteLomo ni parseLomos) — mantener iguales
const LOMOS_PROMPT = `Eres el asistente de catalogación de una biblioteca personal.
Recibes UNA foto de una repisa o estantería con varios libros vistos por el LOMO.
Identifica cada lomo, de izquierda a derecha (si hay varias repisas, de la de arriba a la de abajo), y responde SOLO con un objeto JSON, sin texto adicional:

{
  "libros": [
    {
      "titulo": string | null,      // como está impreso en el lomo; null si no se lee
      "autor": string | null,       // solo si está impreso en el lomo
      "editorial": string | null,   // solo si su nombre está impreso en el lomo
      "texto_lomo": string,         // TODO el texto legible de ese lomo, tal cual, en orden
      "legible": "si" | "parcial" | "no",
      "caja": {"x": n, "y": n, "w": n, "h": n} | null   // rectángulo del lomo en la foto, valores 0–1 desde la esquina superior izquierda
    }
  ],
  "lomos_contados": number          // cuántos lomos de libro ves en total, también los que no se leen
}

Reglas:
- No inventes ni completes con lo que sepas del libro: si el autor no está impreso en el lomo, usa null aunque lo conozcas.
- Si un lomo no se puede leer (borroso, tapado, muy delgado o con reflejo), inclúyelo igual con "legible": "no" y "titulo": null, para que el usuario le tome una foto aparte.
- No incluyas objetos que no sean libros.
- Máximo 80 libros.`;

const foldLomo = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const LEGIBLE = ['si', 'parcial', 'no'];

/** ¿Las palabras de `campo` están impresas en el lomo? (80 % de las palabras de 3+ letras) */
function enLomo(campo, textoLomo) {
  const c = foldLomo(campo).replace(/[^a-z0-9ñ ]+/g, ' ').trim();
  const t = foldLomo(textoLomo).replace(/[^a-z0-9ñ ]+/g, ' ');
  if (!c || !t.trim()) return false;
  const palabras = c.match(/[a-z0-9ñ]{3,}/g);
  if (!palabras) return t.replace(/\s+/g, '').includes(c.replace(/\s+/g, ''));
  const set = new Set(t.match(/[a-z0-9ñ]{2,}/g) || []);
  return palabras.filter((w) => set.has(w)).length / palabras.length >= 0.8;
}

function txt(v, max) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) || null : null;
}

/** Rectángulo de un lomo (puede ser muy delgado). */
function cajaLomo(b) {
  if (!b || typeof b !== 'object') return null;
  const n = (v) => Number(v);
  const box = { x: n(b.x), y: n(b.y), w: n(b.w), h: n(b.h) };
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return null;
  box.x = Math.min(1, Math.max(0, box.x)); box.y = Math.min(1, Math.max(0, box.y));
  box.w = Math.min(box.w, 1 - box.x); box.h = Math.min(box.h, 1 - box.y);
  return box.w >= 0.004 && box.h >= 0.02 ? box : null;
}

/**
 * Limpia la respuesta del modelo. Autor y editorial que no aparecen en el texto del lomo
 * se descartan (vienen de lo que el modelo "sabe", no de la foto); un título que no
 * coincide con el lomo queda marcado para revisar.
 */
function limpiarLomos(raw) {
  const lista = Array.isArray(raw?.libros) ? raw.libros.slice(0, 80) : [];
  const libros = lista.map((l, i) => {
    const texto = txt(l?.texto_lomo, 400) || '';
    let legible = LEGIBLE.includes(l?.legible) ? l.legible : 'parcial';
    let titulo = legible === 'no' ? null : txt(l?.titulo, 300);
    let autor = txt(l?.autor, 300);
    let editorial = txt(l?.editorial, 200);
    let revisar = false;
    if (autor && !enLomo(autor, texto)) autor = null;
    if (editorial && !enLomo(editorial, texto)) editorial = null;
    if (titulo && !enLomo(titulo, texto)) { revisar = true; if (legible === 'si') legible = 'parcial'; }
    if (!titulo) legible = 'no';
    return { pos: i, titulo, autor, editorial, texto_lomo: texto || null, legible, revisar, caja: cajaLomo(l?.caja) };
  });
  const contados = Number(raw?.lomos_contados);
  return {
    libros,
    lomos_contados: Number.isFinite(contados) && contados >= libros.length ? Math.round(contados) : libros.length,
  };
}

// ── Proveedores de lectura ─────────────────────────────────────────────
class ErrorLectura extends Error {
  constructor(msg, status, codigo) { super(msg); this.status = status; this.codigo = codigo; }
}

async function leerConAnthropic(prompt, imgs, maxTokens = 1500) {
  const content = [
    ...imgs.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.base64 } })),
    { type: 'text', text: prompt },
  ];
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(maxTokens > 1500 ? 90000 : 45000),
  });
  if (!r.ok) {
    console.error('anthropic:', r.status, (await r.text()).slice(0, 300));
    throw new ErrorLectura('Claude no respondió', r.status, r.status === 429 ? 'rate_limited' : 'fallo');
  }
  const data = await r.json();
  const text = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  return { datos: parseJson(text), proveedor: 'anthropic', modelo: MODEL };
}

async function leerConOpenRouter(prompt, imgs, maxTokens = 1500) {
  const content = [
    { type: 'text', text: prompt },
    ...imgs.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.base64}` } })),
  ];
  let ultimo = null;
  for (const modelo of OPENROUTER_MODELS) {
    try {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
          'x-title': 'Mi Biblioteca',
        },
        body: JSON.stringify({ model: modelo, temperature: 0, max_tokens: maxTokens, messages: [{ role: 'user', content }] }),
        signal: AbortSignal.timeout(maxTokens > 1500 ? 120000 : 60000),
      });
      if (r.status === 429) {
        // límite de modelos gratuitos (por minuto o por día): otro modelo :free no lo evita
        console.error('openrouter 429:', (await r.text()).slice(0, 200));
        throw new ErrorLectura('Se alcanzó el límite gratuito de OpenRouter', 429, 'rate_limited');
      }
      if (!r.ok) { ultimo = new ErrorLectura(`OpenRouter ${r.status}`, r.status, 'fallo'); console.error('openrouter:', modelo, r.status, (await r.text()).slice(0, 200)); continue; }
      const data = await r.json();
      if (data.error) { ultimo = new ErrorLectura(data.error.message || 'OpenRouter', 502, 'fallo'); console.error('openrouter:', modelo, data.error.message); continue; }
      const text = data.choices?.[0]?.message?.content;
      const plano = Array.isArray(text) ? text.map((c) => c.text || '').join('') : String(text || '');
      if (!plano.trim()) { ultimo = new ErrorLectura('Respuesta vacía', 502, 'fallo'); continue; }
      return { datos: parseJson(plano), proveedor: 'openrouter', modelo: data.model || modelo };
    } catch (e) {
      if (e.codigo === 'rate_limited') throw e;
      ultimo = e; console.error('openrouter:', modelo, e.message);
    }
  }
  throw ultimo || new ErrorLectura('OpenRouter no respondió', 502, 'fallo');
}

/** Orden de proveedores según IA_PROVEEDOR y las claves disponibles. */
function proveedores() {
  const hayOR = !!process.env.OPENROUTER_API_KEY, hayAN = !!process.env.ANTHROPIC_API_KEY;
  const pref = (process.env.IA_PROVEEDOR || 'auto').toLowerCase();
  if (pref === 'openrouter') return hayOR ? [leerConOpenRouter] : [];
  if (pref === 'anthropic') return hayAN ? [leerConAnthropic] : [];
  return [hayOR && leerConOpenRouter, hayAN && leerConAnthropic].filter(Boolean);
}

// Firma real del archivo: el tipo que dice el data URL no basta (podría ser HTML o un script)
const FIRMAS = {
  jpeg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  webp: (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
};

function parseDataUrl(dataUrl) {
  const s = String(dataUrl || '');
  if (s.length > MAX_IMG_BYTES * 1.4) return null;
  const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(s);
  if (!m) return null;
  const buf = Buffer.from(m[3], 'base64');
  if (!buf.length || buf.length > MAX_IMG_BYTES || !FIRMAS[m[2]](buf)) return null;
  return { mime: m[1], ext: m[2] === 'jpeg' ? 'jpg' : m[2], buf, base64: m[3] };
}

/** Límite de uso por usuario en memoria (sin dependencias). Se reinicia al reiniciar la API. */
function limitador(max, ventanaMs) {
  const usos = new Map();
  return (req, res, next) => {
    const clave = String(req.user?.id ?? req.ip);
    const ahora = Date.now();
    const lista = (usos.get(clave) || []).filter((t) => ahora - t < ventanaMs);
    if (lista.length >= max) {
      res.set('Retry-After', String(Math.ceil((ventanaMs - (ahora - lista[0])) / 1000)));
      return res.status(429).json({ error: 'Demasiadas solicitudes seguidas; espera un momento', codigo: 'rate_limited' });
    }
    lista.push(ahora);
    usos.set(clave, lista);
    if (usos.size > 2000) for (const [k, v] of usos) if (!v.some((t) => ahora - t < ventanaMs)) usos.delete(k);
    next();
  };
}

/** Texto corto y limpio; números y booleanos pasan; objetos y arreglos se descartan. */
function texto(v, max) {
  if (v === null) return null;
  if (typeof v === 'string') return v.replace(/\u0000/g, '').trim().slice(0, max);
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'boolean') return v;
  return undefined;
}

/** Solo fotos propias (/portadas/archivo.jpg) o https sin comillas, espacios ni paréntesis */
function urlImagen(v) {
  const s = String(v || '');
  if (/^\/portadas\/[\w.-]+$/.test(s)) return s;
  if (s.length <= 500 && /^https:\/\/[^\s"'()<>\\]+$/.test(s)) return s;
  return '';
}

function parseJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('Respuesta sin JSON');
  return JSON.parse(s.slice(a, b + 1));
}

// ── Validación de un libro (crear y editar) ─────────────────────────────
// Solo estas columnas llegan a la base; usuario_id, id y leido_en del navegador se ignoran.
const COLUMNAS_LIBRO = ['titulo', 'autor', 'quien', 'prio', 'genero', 'nota', 'comprado', 'via_foto',
  'descripcion', 'paginas', 'portada_url', 'contraportada_url', 'portada_ratio', 'color_lomo', 'orden_estante',
  'formato', 'estado_lectura', 'nota_resumen', 'notas', 'categorias', 'isbn', 'editorial'];
const LARGOS = { autor: 300, quien: 120, prio: 20, genero: 200, nota: 2000, descripcion: 4000, nota_resumen: 1500, editorial: 200 };
const ESTADOS = ['pendiente', 'leyendo', 'leido'];

/**
 * Limpia los campos de un libro. Al crear (parcial=false) pone valores por defecto;
 * al editar (parcial=true) solo devuelve los campos que vinieron y son válidos.
 */
function limpiarLibro(b, { parcial = false } = {}) {
  const tiene = (k) => !parcial || Object.prototype.hasOwnProperty.call(b, k);
  const v = {};
  for (const [k, max] of Object.entries(LARGOS)) if (tiene(k)) v[k] = texto(b[k], max);
  if (tiene('titulo')) {
    v.titulo = typeof b.titulo === 'string' && b.titulo.trim() ? b.titulo.replace(/\u0000/g, '').trim().slice(0, 300) : undefined;
  }
  if (tiene('comprado')) v.comprado = typeof b.comprado === 'boolean' ? b.comprado : undefined;
  if (tiene('via_foto')) v.via_foto = typeof b.via_foto === 'boolean' ? b.via_foto : undefined;
  if (tiene('color_lomo')) {
    v.color_lomo = typeof b.color_lomo === 'string' && /^#[0-9a-f]{6}$/i.test(b.color_lomo) ? b.color_lomo
      : b.color_lomo === '' ? '' : undefined;
  }
  if (tiene('paginas')) v.paginas = Number.isFinite(+b.paginas) && +b.paginas > 0 && +b.paginas <= 5000 ? Math.round(+b.paginas) : null;
  if (tiene('orden_estante')) v.orden_estante = Number.isInteger(+b.orden_estante) && b.orden_estante !== null && b.orden_estante !== '' ? +b.orden_estante : null;
  if (tiene('formato')) v.formato = ['fisico', 'virtual'].includes(b.formato) ? b.formato : parcial ? undefined : 'fisico';
  if (tiene('estado_lectura')) v.estado_lectura = ESTADOS.includes(b.estado_lectura) ? b.estado_lectura : parcial ? undefined : 'pendiente';
  if (tiene('portada_ratio')) v.portada_ratio = +b.portada_ratio > 0.4 && +b.portada_ratio < 1.3 ? +b.portada_ratio : null;
  if (tiene('portada_url')) v.portada_url = urlImagen(b.portada_url);
  if (tiene('contraportada_url')) v.contraportada_url = urlImagen(b.contraportada_url);
  if (tiene('isbn')) v.isbn = b.isbn ? String(b.isbn).replace(/[^\dX]/gi, '').slice(0, 13) || null : null;
  if (tiene('notas')) v.notas = b.notas !== undefined ? limpiarNotas(b.notas) : undefined;
  if (tiene('categorias')) v.categorias = b.categorias !== undefined ? limpiarCategorias(b.categorias) : undefined;
  for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k];
  return v;
}

module.exports = Object.assign(function estanteriaRoutes(app, pool, { auth, puedeEditar = (req) => req.user?.rol !== 'lector' } = {}) {
  if (!auth) throw new Error('estanteria-routes: falta el middleware auth');
  // El cuerpo se lee DESPUÉS de verificar el token: nadie sin sesión puede mandar 12 MB.
  const big = express.json({ limit: '12mb' });
  const limiteFotos = limitador(40, 60 * 60 * 1000);          // 40 fotos por hora
  const limiteLecturaMin = limitador(8, 60 * 1000);           // 8 lecturas por minuto
  const limiteLecturaDia = limitador(60, 24 * 60 * 60 * 1000); // 60 lecturas por día
  const limiteCrear = limitador(60, 10 * 60 * 1000);          // 60 libros cada 10 min

  const soloEditores = (req, res, next) =>
    puedeEditar(req) ? next() : res.status(403).json({ error: 'Tu rol no puede agregar libros' });

  // ── Subir portada / contraportada ────────────────────────────────────
  app.post('/api/portadas', auth, soloEditores, limiteFotos, big, async (req, res) => {
    const img = parseDataUrl(req.body?.imagen);
    if (!img) return res.status(400).json({ error: 'Imagen inválida (JPEG/PNG/WebP, máx. 4 MB)' });
    try {
      await fs.mkdir(PORTADAS_DIR, { recursive: true });
      const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${img.ext}`;
      await fs.writeFile(path.join(PORTADAS_DIR, name), img.buf);
      res.status(201).json({ url: `${PORTADAS_URL}/${name}` });
    } catch (e) {
      console.error('portadas:', e.message);
      res.status(500).json({ error: 'No se pudo guardar la imagen' });
    }
  });

  // ── Leer datos de las fotos (OpenRouter gratis y/o Claude) ──────────
  app.post('/api/libros/analizar', auth, soloEditores, limiteLecturaMin, limiteLecturaDia, big, async (req, res) => {
    const lista = proveedores();
    if (!lista.length) return res.status(503).json({ error: 'La lectura con IA no está configurada', codigo: 'unavailable' });
    const front = parseDataUrl(req.body?.portada);
    const back = req.body?.contraportada ? parseDataUrl(req.body.contraportada) : null;
    if (!front) return res.status(400).json({ error: 'Falta la foto de la portada' });

    const prompt = SCAN_PROMPT +
      `\n\nCategorías existentes: ${limpiarCategorias(req.body?.categorias).join(' | ') || '(ninguna)'}.` +
      `\nImágenes adjuntas: ${back ? 'portada y contraportada' : 'solo portada'}.`;
    const imgs = [front, back].filter(Boolean);

    let ultimo = null;
    for (const leer of lista) {
      try {
        const { datos, proveedor, modelo } = await leer(prompt, imgs);
        return res.json({ ...completarDesdeTexto(datos), _proveedor: proveedor, _modelo: modelo });
      } catch (e) {
        ultimo = e;
        console.error('analizar:', e.message);
      }
    }
    // Al navegador solo va un mensaje general; el detalle del proveedor queda en el registro
    const limitado = ultimo?.codigo === 'rate_limited';
    res.status(limitado ? 429 : 502).json({
      error: limitado ? 'Se alcanzó el límite de lecturas; intenta más tarde' : 'No se pudieron leer las fotos',
      codigo: limitado ? 'rate_limited' : 'fallo',
    });
  });

  // ── Leer varios libros de una foto de la repisa (lomos) ──────────────
  app.post('/api/libros/analizar-lomos', auth, soloEditores, limiteLecturaMin, limiteLecturaDia, big, async (req, res) => {
    const lista = proveedores();
    if (!lista.length) return res.status(503).json({ error: 'La lectura con IA no está configurada', codigo: 'unavailable' });
    const foto = parseDataUrl(req.body?.foto);
    if (!foto) return res.status(400).json({ error: 'Falta la foto de la repisa' });
    let ultimo = null;
    for (const leer of lista) {
      try {
        const { datos, proveedor, modelo } = await leer(LOMOS_PROMPT, [foto], 6000);
        return res.json({ ...limpiarLomos(datos), _proveedor: proveedor, _modelo: modelo });
      } catch (e) {
        ultimo = e;
        console.error('analizar-lomos:', e.message);
      }
    }
    const limitado = ultimo?.codigo === 'rate_limited';
    res.status(limitado ? 429 : 502).json({
      error: limitado ? 'Se alcanzó el límite de lecturas; intenta más tarde' : 'No se pudo leer la foto',
      codigo: limitado ? 'rate_limited' : 'fallo',
    });
  });

  // ── ¿Con qué se leen las fotos? (para el texto de la interfaz) ──────
  app.get('/api/libros/analizar/estado', auth, (req, res) => {
    const lista = proveedores().map((f) => (f === leerConOpenRouter ? 'openrouter' : 'anthropic'));
    res.json({ disponible: lista.length > 0, proveedores: lista, modelos: lista[0] === 'openrouter' ? OPENROUTER_MODELS : [MODEL] });
  });

  // ── Crear libro con todos los campos de la estantería ────────────────
  // Si ya tienes POST /api/libros, reemplázalo por este o copia la lista de columnas.
  const soloObjeto = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});

  app.post('/api/libros', auth, soloEditores, limiteCrear, express.json({ limit: '1mb' }), async (req, res) => {
    const b = soloObjeto(req.body);
    if (typeof b.titulo !== 'string' || !b.titulo.trim()) return res.status(400).json({ error: 'El título es obligatorio' });
    const v = limpiarLibro(b);
    const cols = COLUMNAS_LIBRO.filter((c) => v[c] !== undefined);
    const vals = cols.map((c) => v[c]);
    cols.push('usuario_id'); vals.push(req.user.id);
    if (v.estado_lectura === 'leido') { cols.push('leido_en'); vals.push(new Date()); }
    try {
      const { rows } = await pool.query(
        `INSERT INTO libros (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
        vals
      );
      const { usuario_id, ...libro } = rows[0]; // la estantería no necesita saber de quién es
      res.status(201).json(libro);
    } catch (e) {
      console.error('crear libro:', e.message);
      res.status(500).json({ error: 'No se pudo guardar el libro' });
    }
  });
}, { limpiarNotas, limpiarCategorias, completarDesdeTexto, limpiarLomos, enLomo, isbnValido, respaldadoPorTexto, parseDataUrl, urlImagen, limitador, limpiarLibro, COLUMNAS_LIBRO, ESTADOS });
