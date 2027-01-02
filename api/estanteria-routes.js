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
const { leerConLector, leerLomosConLector, lectorDisponible, lectorUrl } = require('./lector');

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

// Copia de estanteria/src/scan/prompt.js (SHELF_PROMPT) — mantener iguales
const SHELF_PROMPT = `Eres el asistente de catalogación de una biblioteca personal.
Recibes UNA foto de un estante o de una pila de libros en la que se ven los LOMOS.
Lee cada lomo y responde SOLO con un objeto JSON, sin texto adicional:

{
  "libros": [
    {
      "titulo": string,                          // tal como está impreso en el lomo
      "autor": string | null,                    // como aparece en el lomo; null si no se ve
      "editorial": string | null,                // nombre o logo legible de la editorial; null si no se ve
      "caja": {"x": n, "y": n, "w": n, "h": n},  // rectángulo de ESE lomo completo (de borde a borde y de la cabeza al pie), valores 0–1 desde la esquina superior izquierda de la imagen
      "categorias": string[],                    // 0 a 2 de la lista dada; [] si no estás seguro
      "confianza": "alta" | "media" | "baja"
    }
  ]
}

Reglas:
- Un elemento por lomo, en orden de izquierda a derecha (de arriba abajo si los libros están acostados).
- Lee solo lo que está impreso en cada lomo: no completes con lo que sepas del libro. Si un lomo no se puede leer, no lo incluyas.
- Cada caja cubre solo su lomo: las cajas de lomos vecinos no se superponen.`;

// Copia de estanteria/src/scan/completar.js — mantener iguales
const SIN_DATO = /^(null|undefined|n\/?a|none|unknown|desconocid[oa]|no (se ve|visible|legible|disponible)|sin (autor|t[íi]tulo))\.?$/i;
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
  // algunos modelos gratuitos responden con listas o con «desconocido» en vez de null
  if (!out.autor && out.autores) out.autor = out.autores;
  for (const k of ['titulo', 'subtitulo', 'autor', 'editorial']) {
    const v = Array.isArray(out[k]) ? out[k].filter((x) => typeof x === 'string').join(', ') : out[k];
    const s = typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '';
    // «Desconocido» sí puede ser el título de un libro
    out[k] = s && (!SIN_DATO.test(s) || (k === 'titulo' && /^(none|unknown|desconocid[oa])$/i.test(s))) ? s : null;
  }
  // el resumen solo se acepta si está en el texto de la contraportada (nunca inventado ni redactado)
  if (typeof out.descripcion === 'string' && out.descripcion.trim()) {
    out.descripcion = out.descripcion.replace(/[ \t]+/g, ' ').trim();
    if (!respaldadoPorTexto(out.descripcion, texto)) { out.descripcion = null; out._descripcion_descartada = true; }
  } else out.descripcion = null;
  return out;
}

// ── Proveedores de lectura ─────────────────────────────────────────────
class ErrorLectura extends Error {
  constructor(msg, status, codigo) { super(msg); this.status = status; this.codigo = codigo; }
}

async function leerConAnthropic(prompt, imgs, { maxTokens = 2000 } = {}) {
  const content = [
    ...imgs.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.base64 } })),
    { type: 'text', text: prompt },
  ];
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(45000),
  });
  if (!r.ok) {
    console.error('anthropic:', r.status, (await r.text()).slice(0, 300));
    throw new ErrorLectura('Claude no respondió', r.status, r.status === 429 ? 'rate_limited' : 'fallo');
  }
  const data = await r.json();
  const text = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  return { datos: extraerJson(text), proveedor: 'anthropic', modelo: MODEL };
}

async function leerConOpenRouter(prompt, imgs, { maxTokens = 2000 } = {}) {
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
        // los modelos que razonan (p. ej. Nova 2 Lite) gastan tokens antes de responder:
        // se pide razonamiento corto y no devuelto, y hay margen para el JSON
        body: JSON.stringify({
          model: modelo, temperature: 0, max_tokens: maxTokens + 2000,
          reasoning: { effort: 'low', exclude: true },
          messages: [{ role: 'user', content }],
        }),
        signal: AbortSignal.timeout(45000), // Nginx corta a los 120 s: deben caber dos modelos y el lector
      });
      if (r.status === 429) {
        console.error('openrouter 429:', modelo, (await r.text()).slice(0, 300));
        ultimo = new ErrorLectura('Se alcanzó el límite gratuito de OpenRouter', 429, 'rate_limited');
        // Con X-RateLimit-Limit el límite es de la cuenta (por minuto o por día) y otro modelo
        // gratuito no lo evita. Sin ella, está saturado el proveedor de ESE modelo: se prueba el siguiente.
        if (r.headers.get('x-ratelimit-limit')) throw Object.assign(ultimo, { deLaCuenta: true });
        continue;
      }
      if (!r.ok) { ultimo = new ErrorLectura(`OpenRouter ${r.status}`, r.status, 'fallo'); console.error('openrouter:', modelo, r.status, (await r.text()).slice(0, 200)); continue; }
      const data = await r.json();
      if (data.error) { ultimo = new ErrorLectura(data.error.message || 'OpenRouter', 502, 'fallo'); console.error('openrouter:', modelo, data.error.message); continue; }
      const text = data.choices?.[0]?.message?.content;
      const plano = Array.isArray(text) ? text.map((c) => c.text || '').join('') : String(text || '');
      if (!plano.trim()) { ultimo = new ErrorLectura('Respuesta vacía', 502, 'fallo'); console.error('openrouter:', modelo, 'vacía', data.choices?.[0]?.finish_reason); continue; }
      let datos;
      try { datos = extraerJson(plano); } catch (e) {
        // respuesta cortada o sin JSON: se prueba el siguiente modelo
        ultimo = new ErrorLectura(`JSON inválido (${data.choices?.[0]?.finish_reason || '?'})`, 502, 'fallo');
        console.error('openrouter:', modelo, ultimo.message);
        continue;
      }
      if (data.choices?.[0]?.finish_reason === 'length') console.error('openrouter:', modelo, 'respuesta cortada; se usó lo completo');
      return { datos, proveedor: 'openrouter', modelo: data.model || modelo };
    } catch (e) {
      if (e.deLaCuenta) throw e;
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

// Copia de estanteria/src/scan/json.js — mantener iguales
function extraerJson(text) {
  if (text && typeof text === 'object') return text;
  const s = String(text || '');
  const a = s.indexOf('{');
  if (a < 0) throw new Error('Respuesta sin JSON');
  const b = s.lastIndexOf('}');
  if (b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* se intenta reparar */ } }

  // Recorre la respuesta y anota dónde termina cada objeto o lista completos
  const pila = [], cortes = [];
  let enTexto = false, escape = false;
  for (let i = a; i < s.length; i++) {
    const ch = s[i];
    if (enTexto) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') enTexto = false;
      continue;
    }
    if (ch === '"') enTexto = true;
    else if (ch === '{' || ch === '[') pila.push(ch);
    else if (ch === '}' || ch === ']') {
      pila.pop();
      if (!pila.length) { try { return JSON.parse(s.slice(a, i + 1)); } catch { break; } }
      cortes.push({ fin: i + 1, pila: pila.slice() });
    }
  }
  const cierra = (p) => p.slice().reverse().map((c) => (c === '{' ? '}' : ']')).join('');
  // a) cortada dentro de un texto (p. ej. texto_visible, que va al final): se cierra el texto
  if (enTexto) {
    const base = s.slice(a).replace(/\\+$/, '');
    try { return JSON.parse(base + '"' + cierra(pila)); } catch { /* sigue */ }
  }
  // b) se vuelve al último objeto o lista completos y se cierra lo que quedó abierto
  for (let k = cortes.length - 1; k >= 0 && k >= cortes.length - 80; k--) {
    try { return JSON.parse(s.slice(a, cortes[k].fin) + cierra(cortes[k].pila)); } catch { /* el anterior */ }
  }
  throw new Error('JSON incompleto');
}

/** Lomos leídos de la foto del estante: solo texto corto y cajas numéricas. */
function limpiarLomos(datos) {
  const lista = Array.isArray(datos) ? datos : Array.isArray(datos?.libros) ? datos.libros : [];
  const num = (v) => (v !== null && v !== '' && Number.isFinite(+v) ? Math.min(1, Math.max(0, +v)) : null);
  const corto = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, max) || null : null);
  return lista.slice(0, 60).map((l) => {
    const c = l?.caja && typeof l.caja === 'object' ? l.caja : null;
    const caja = c && ['x', 'y', 'w', 'h'].every((k) => num(c[k]) !== null)
      ? { x: num(c.x), y: num(c.y), w: num(c.w), h: num(c.h) } : null;
    return {
      titulo: corto(l?.titulo, 300),
      autor: corto(l?.autor, 300),
      editorial: corto(l?.editorial, 200),
      caja,
      categorias: limpiarCategorias(l?.categorias).slice(0, 3),
      confianza: ['alta', 'media', 'baja'].includes(l?.confianza) ? l.confianza : 'media',
    };
  }).filter((l) => l.titulo);
}

// ── Validación de un libro (crear y editar) ─────────────────────────────
// Solo estas columnas llegan a la base; usuario_id, id y leido_en del navegador se ignoran.
const COLUMNAS_LIBRO = ['titulo', 'autor', 'quien', 'prio', 'genero', 'nota', 'comprado', 'via_foto',
  'descripcion', 'paginas', 'portada_url', 'contraportada_url', 'portada_ratio', 'color_lomo', 'color_tinta', 'lomo_url', 'orden_estante',
  'formato', 'estado_lectura', 'nota_resumen', 'notas', 'categorias', 'isbn', 'editorial', 'deseo'];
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
  if (tiene('deseo')) v.deseo = typeof b.deseo === 'boolean' ? b.deseo : undefined;
  if (tiene('via_foto')) v.via_foto = typeof b.via_foto === 'boolean' ? b.via_foto : undefined;
  for (const k of ['color_lomo', 'color_tinta']) {
    if (tiene(k)) v[k] = typeof b[k] === 'string' && /^#[0-9a-f]{6}$/i.test(b[k]) ? b[k].toLowerCase()
      : b[k] === '' || b[k] == null ? '' : undefined;
  }
  if (tiene('paginas')) v.paginas = Number.isFinite(+b.paginas) && +b.paginas > 0 && +b.paginas <= 5000 ? Math.round(+b.paginas) : null;
  if (tiene('orden_estante')) v.orden_estante = Number.isInteger(+b.orden_estante) && b.orden_estante !== null && b.orden_estante !== '' ? +b.orden_estante : null;
  if (tiene('formato')) v.formato = ['fisico', 'virtual'].includes(b.formato) ? b.formato : parcial ? undefined : 'fisico';
  if (tiene('estado_lectura')) v.estado_lectura = ESTADOS.includes(b.estado_lectura) ? b.estado_lectura : parcial ? undefined : 'pendiente';
  if (tiene('portada_ratio')) v.portada_ratio = +b.portada_ratio > 0.4 && +b.portada_ratio < 1.3 ? +b.portada_ratio : null;
  if (tiene('portada_url')) v.portada_url = urlImagen(b.portada_url);
  if (tiene('contraportada_url')) v.contraportada_url = urlImagen(b.contraportada_url);
  if (tiene('lomo_url')) v.lomo_url = urlImagen(b.lomo_url);
  if (tiene('isbn')) v.isbn = b.isbn ? String(b.isbn).replace(/[^\dX]/gi, '').slice(0, 13) || null : null;
  if (tiene('notas')) v.notas = b.notas !== undefined ? limpiarNotas(b.notas) : undefined;
  if (tiene('categorias')) v.categorias = b.categorias !== undefined ? limpiarCategorias(b.categorias) : undefined;
  for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k];
  return v;
}

module.exports = Object.assign(function estanteriaRoutes(app, pool, { auth, puedeEditar = (req) => req.user?.rol !== 'lector', actividad, fotos } = {}) {
  const registrar = actividad?.registrar || (() => Promise.resolve());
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
      if (fotos && !(await fotos.cabe(req.user.id, img.buf.length))) {
        return res.status(413).json({ error: 'Llegaste al tope de espacio para fotos; borra libros que ya no quieras o avisa al administrador', codigo: 'sin_espacio' });
      }
      await fs.mkdir(PORTADAS_DIR, { recursive: true });
      const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${img.ext}`;
      await fotos?.anotar(name, req.user.id, img.buf.length); // antes de escribir: así nunca queda un archivo sin anotar
      await fs.writeFile(path.join(PORTADAS_DIR, name), img.buf);
      res.status(201).json({ url: `${PORTADAS_URL}/${name}` });
    } catch (e) {
      console.error('portadas:', e.message);
      res.status(500).json({ error: 'No se pudo guardar la imagen' });
    }
  });

  // ── Leer datos de las fotos ──────────────────────────────────────────
  // 1) Lector local (LECTOR_URL): código de barras/ISBN impreso + catálogo abierto. Gratis.
  //    Basta si dio con el libro (ISBN en el catálogo, o título y autor impresos que coinciden).
  // 2) IA (OpenRouter gratis y/o Claude), si hay clave: lee mejor que el lector un título suelto.
  //    Si la IA falla o llegó a su límite, se devuelve lo que alcanzó a leer el lector.
  app.post('/api/libros/analizar', auth, soloEditores, limiteLecturaMin, limiteLecturaDia, big, async (req, res) => {
    const lista = proveedores();
    const conLector = !!lectorUrl();
    if (!lista.length && !conLector) return res.status(503).json({ error: 'La lectura de fotos no está configurada', codigo: 'unavailable' });
    const front = parseDataUrl(req.body?.portada);
    const lomos = req.body?.modo === 'lomos';
    const back = !lomos && req.body?.contraportada ? parseDataUrl(req.body.contraportada) : null;
    if (!front) return res.status(400).json({ error: lomos ? 'Falta la foto del estante' : 'Falta la foto de la portada' });


    let delLector = null;
    const responderLector = (extra = {}) => {
      registrar(req, 'lectura_fotos', { detalle: { proveedor: 'lector', metodo: delLector._metodo || null, isbn: !!delLector.isbn } });
      return res.json({ ...delLector, ...extra, _proveedor: 'lector' });
    };
    if (!lomos && conLector) {
      try {
        delLector = await leerConLector({ front, back });
        if (delLector && (delLector.confianza === 'alta' || !lista.length)) return responderLector();
      } catch (e) {
        console.error('analizar lector:', e.message);
      }
      if (!lista.length) return res.status(502).json({ error: 'No se pudieron leer las fotos', codigo: 'fallo' });
    }

    if (lomos && conLector) {
      try {
        const libros = await leerLomosConLector(front);
        if (libros.length) {
          registrar(req, 'lectura_lomos', { detalle: { proveedor: 'lector', lomos: libros.length } });
          return res.json({ libros, _proveedor: 'lector' });
        }
      } catch (e) {
        console.error('analizar lomos lector:', e.message);
      }
      if (!lista.length) return res.status(502).json({ error: 'No se pudieron leer los lomos', codigo: 'fallo' });
    }

    if (lomos) {
      const prompt = SHELF_PROMPT + `\n\nCategorías existentes: ${limpiarCategorias(req.body?.categorias).join(' | ') || '(ninguna)'}.`;
      let ultimo = null;
      for (const leer of lista) {
        try {
          const { datos, proveedor, modelo } = await leer(prompt, [front], { maxTokens: 4000 });
          const libros = limpiarLomos(datos);
          registrar(req, 'lectura_lomos', { detalle: { proveedor, lomos: libros.length } });
          return res.json({ libros, _proveedor: proveedor, _modelo: modelo });
        } catch (e) { ultimo = e; console.error('analizar lomos:', e.message); }
      }
      const limitado = ultimo?.codigo === 'rate_limited';
      return res.status(limitado ? 429 : 502).json({
        error: limitado ? 'Se alcanzó el límite de lecturas; intenta más tarde' : 'No se pudieron leer los lomos',
        codigo: limitado ? 'rate_limited' : 'fallo',
      });
    }

    const prompt = SCAN_PROMPT +
      `\n\nCategorías existentes: ${limpiarCategorias(req.body?.categorias).join(' | ') || '(ninguna)'}.` +
      `\nImágenes adjuntas: ${back ? 'portada y contraportada' : 'solo portada'}.`;
    const imgs = [front, back].filter(Boolean);

    let ultimo = null;
    for (const leer of lista) {
      try {
        const { datos, proveedor, modelo } = await leer(prompt, imgs);
        const leido = completarDesdeTexto(datos);
        if (!leido.titulo) throw new ErrorLectura('La IA no encontró el título', 502, 'fallo');
        // el ISBN del código de barras es exacto; la IA puede equivocar un dígito
        if (delLector?.isbn) leido.isbn = delLector.isbn;
        registrar(req, 'lectura_fotos', { detalle: { proveedor } });
        return res.json({ ...leido, _proveedor: proveedor, _modelo: modelo });
      } catch (e) {
        ultimo = e;
        console.error('analizar:', e.message);
      }
    }
    // Al navegador solo va un mensaje general; el detalle del proveedor queda en el registro
    const limitado = ultimo?.codigo === 'rate_limited';
    if (delLector) return responderLector({ _ia: limitado ? 'rate_limited' : 'fallo' });
    res.status(limitado ? 429 : 502).json({
      error: limitado ? 'Se alcanzó el límite de lecturas; intenta más tarde' : 'No se pudieron leer las fotos',
      codigo: limitado ? 'rate_limited' : 'fallo',
    });
  });

  // ── ¿Con qué se leen las fotos? (para el texto de la interfaz) ──────
  app.get('/api/libros/analizar/estado', auth, async (req, res) => {
    const ia = proveedores().map((f) => (f === leerConOpenRouter ? 'openrouter' : 'anthropic'));
    const lector = lectorUrl() ? await lectorDisponible() : false;
    const lista = [...(lector ? ['lector'] : []), ...ia];
    res.json({
      disponible: lista.length > 0, proveedores: lista, lomos: lista.length > 0,
      modelos: ia[0] === 'openrouter' ? OPENROUTER_MODELS : ia.length ? [MODEL] : [],
    });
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
      registrar(req, 'libro_creado', { objeto: 'libro', objetoId: libro.id, detalle: { titulo: libro.titulo, via_foto: !!libro.via_foto, ...(libro.deseo ? { deseo: true } : {}) } });
      res.status(201).json(libro);
    } catch (e) {
      console.error('crear libro:', e.message);
      res.status(500).json({ error: 'No se pudo guardar el libro' });
    }
  });
}, { limpiarNotas, limpiarCategorias, completarDesdeTexto, isbnValido, respaldadoPorTexto, parseDataUrl, urlImagen, limitador, limpiarLibro, COLUMNAS_LIBRO, ESTADOS, extraerJson, limpiarLomos, SHELF_PROMPT });
