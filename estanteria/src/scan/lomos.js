// Lomos fotografados en un estante: ajuste fino del recorte y colores originales.
// Funciones puras sobre píxeles RGBA ({ data, width, height }): se usan en el
// navegador (canvas) y en Node (scripts de carga) sin cambios.

/** Caja de un lomo: valores 0–1, angosta y alta (o ancha y baja si el libro está acostado). */
export function validSpineBox(b) {
  if (!b || typeof b !== 'object') return false;
  const { x, y, w, h } = b;
  return [x, y, w, h].every((v) => typeof v === 'number' && Number.isFinite(v)) &&
    x >= -0.01 && y >= -0.01 && w >= 0.008 && h >= 0.008 && x + w <= 1.01 && y + h <= 1.01 &&
    Math.max(w, h) >= 0.08;
}

/** Normaliza la caja que devuelve el modelo (x,y,w,h o x1,y1,x2,y2). */
export function normalizeSpineBox(b) {
  if (!b || typeof b !== 'object') return null;
  let box = b;
  if ('x1' in b && 'x2' in b) box = { x: +b.x1, y: +b.y1, w: +b.x2 - +b.x1, h: +b.y2 - +b.y1 };
  const c = (v) => Math.min(1, Math.max(0, Number(v)));
  box = { x: c(box.x), y: c(box.y), w: c(box.w), h: c(box.h) };
  box.w = Math.min(box.w, 1 - box.x);
  box.h = Math.min(box.h, 1 - box.y);
  return validSpineBox(box) ? box : null;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Color medio de cada franja perpendicular al eje corto (columna si el lomo está de pie). */
function franjas({ data, width: W }, a0, a1, l0, l1, vertical) {
  const out = [];
  const paso = Math.max(1, Math.floor((l1 - l0) / 240));
  for (let a = a0; a <= a1; a++) {
    let r = 0, g = 0, b = 0, k = 0;
    for (let l = l0; l < l1; l += paso) {
      const i = ((vertical ? l * W + a : a * W + l)) * 4;
      r += data[i]; g += data[i + 1]; b += data[i + 2]; k++;
    }
    out.push(k ? [r / k, g / k, b / k] : [0, 0, 0]);
  }
  return out;
}
function mediana3(lista) {
  const m = (i) => { const v = lista.map((c) => c[i]).sort((p, q) => p - q); return v[Math.floor(v.length / 2)] ?? 0; };
  return [m(0), m(1), m(2)];
}

function gris(px, i) { return 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; }

/**
 * Ajusta los bordes de la caja a los cambios fuertes de la foto (la separación
 * entre lomos y el borde del estante). La IA ubica bien el lomo pero sus bordes
 * suelen quedar corridos unos píxeles; aquí se buscan solo cerca de cada borde.
 */
export function refineSpineBox(img, box) {
  const { data, width: W, height: H } = img;
  const vertical = box.h * H >= box.w * W; // lomo de pie (lo normal en un estante)
  const out = { ...box };
  const px = (v, n) => Math.round(v * n);

  // Perfil del gradiente a lo largo del eje corto, promediado sobre el eje largo.
  const perfil = (a0, a1, b0, b1, eje) => {
    const n = a1 - a0, prof = new Float32Array(Math.max(0, n));
    const paso = Math.max(1, Math.floor((b1 - b0) / 220));
    for (let a = a0; a < a1; a++) {
      let s = 0, k = 0;
      for (let b = b0; b < b1; b += paso) {
        const [x, y] = eje === 'x' ? [a, b] : [b, a];
        if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
        const i = (y * W + x) * 4;
        const d = eje === 'x' ? gris(data, i + 4) - gris(data, i - 4) : gris(data, i + W * 4) - gris(data, i - W * 4);
        s += Math.abs(d); k++;
      }
      prof[a - a0] = k ? s / k : 0;
    }
    return prof;
  };
  // Mejor borde en [c - r, c + r]; se acepta solo si sobresale del ruido.
  const borde = (prof, a0, c, r) => {
    let best = -1, bv = 0;
    const lo = Math.max(a0, c - r), hi = Math.min(a0 + prof.length - 1, c + r);
    for (let a = lo; a <= hi; a++) if (prof[a - a0] > bv) { bv = prof[a - a0]; best = a; }
    const vals = Array.from(prof).sort((p, q) => p - q);
    const mediana = vals[Math.floor(vals.length / 2)] || 0;
    return best >= 0 && bv > mediana * 1.8 + 2 ? best : c;
  };

  // 1) Laterales: desde el centro del lomo hacia afuera, hasta la primera franja
  //    que ya no se parece al lomo (la sombra entre libros o el lomo vecino).
  {
    const N = vertical ? W : H, M = vertical ? H : W;
    const c0 = px(vertical ? box.x : box.y, N), c1 = px(vertical ? box.x + box.w : box.y + box.h, N);
    const ancho = Math.max(4, c1 - c0), r = Math.max(3, Math.round(ancho * 0.3));
    const l0 = px(vertical ? box.y + box.h * 0.2 : box.x + box.w * 0.2, M);
    const l1 = px(vertical ? box.y + box.h * 0.8 : box.x + box.w * 0.8, M);
    const a0 = Math.max(0, c0 - r), a1 = Math.min(N - 1, c1 + r);
    const cols = franjas(img, a0, a1, l0, l1, vertical);
    const centro = cols.slice(c0 - a0 + Math.round(ancho * 0.3), c1 - a0 - Math.round(ancho * 0.3) + 1);
    const ref = mediana3(centro.length ? centro : cols);
    const lejos = (a) => dist(cols[a - a0], ref) > 42;
    const camina = (desde, hasta, dir) => {
      for (let a = desde; dir < 0 ? a >= hasta : a <= hasta; a += dir) {
        const b = a + dir;
        if (b < a0 || b > a1) return null;
        if (lejos(a) && lejos(b)) return a - dir; // última franja que todavía es lomo
      }
      return null;
    };
    const mitad = Math.round((c0 + c1) / 2);
    const izq = camina(mitad, a0, -1), der = camina(mitad, a1, 1);
    // si no hay un corte claro, o recorta demasiado, se respeta el borde que vino
    const n0 = izq != null && izq <= c0 + ancho * 0.3 ? izq : c0;
    const n1 = der != null && der >= c1 - ancho * 0.3 ? der + 1 : c1;
    if (vertical) { out.x = n0 / N; out.w = (n1 - n0) / N; } else { out.y = n0 / N; out.h = (n1 - n0) / N; }
  }
  // 2) Extremos del eje largo (cabeza y pie del libro), sobre la franja central del lomo
  {
    const largo = vertical ? 'y' : 'x', N = vertical ? H : W, M = vertical ? W : H;
    const c0 = px(vertical ? out.y : out.x, N), c1 = px(vertical ? out.y + out.h : out.x + out.w, N);
    const alto = Math.max(8, c1 - c0), r = Math.max(4, Math.round(alto * 0.06));
    const l0 = px(vertical ? out.x + out.w * 0.25 : out.y + out.h * 0.25, M);
    const l1 = px(vertical ? out.x + out.w * 0.75 : out.y + out.h * 0.75, M);
    const a0 = Math.max(1, c0 - r), a1 = Math.min(N - 1, c1 + r);
    const prof = perfil(a0, a1, l0, l1, largo);
    const n0 = borde(prof, a0, c0, r), n1 = borde(prof, a0, c1, r);
    if (n1 - n0 > alto * 0.85) {
      if (vertical) { out.y = n0 / N; out.h = (n1 - n0) / N; } else { out.x = n0 / N; out.w = (n1 - n0) / N; }
    }
  }
  return out;
}


/**
 * Colores del lomo recortado: fondo (el color que más área ocupa) y tinta
 * (el color del título: el más abundante de los que se distinguen del fondo).
 * Se ignoran los bordes, donde entran sombras y los lomos vecinos.
 */
export function spineColors(img) {
  const { data, width: W, height: H } = img;
  const vertical = H >= W;
  // Se ignoran los bordes, donde entran sombras y los lomos vecinos.
  const x0 = Math.round(W * (vertical ? 0.12 : 0.04)), x1 = Math.round(W * (vertical ? 0.88 : 0.96));
  const y0 = Math.round(H * (vertical ? 0.04 : 0.12)), y1 = Math.round(H * (vertical ? 0.96 : 0.88));
  const paso = Math.max(1, Math.round(Math.sqrt(((x1 - x0) * (y1 - y0)) / 60000)));
  // Fondo: todo el lomo. Tinta: el tramo central del eje largo, donde va el título
  // (en los extremos suelen ir el logo de la editorial y el número de colección).
  const fondo = histograma(data, W, x0, x1, y0, y1, paso);
  if (!fondo.total) return { fondo: null, tinta: null };
  // (y en el centro del ancho: en los costados asoma el borde de la cubierta)
  const [t0, t1] = vertical ? [Math.round(W * 0.25), Math.round(W * 0.75)] : [Math.round(W * 0.15), Math.round(W * 0.85)];
  const [u0, u1] = vertical ? [Math.round(H * 0.15), Math.round(H * 0.85)] : [Math.round(H * 0.25), Math.round(H * 0.75)];
  const medio = histograma(data, W, t0, t1, u0, u1, paso);

  const bg = grupo(fondo.lista, grupo(fondo.lista, fondo.lista[0].c, 38).c, 38);

  // Tinta: entre los colores lejanos al fondo, el que más pesa; el color (un título
  // rojo o azul) pesa mucho más que los grises (sombras, nombre del autor).
  let mejor = null;
  for (const e of medio.lista.slice(0, 400)) {
    const d = dist(e.c, bg.c);
    if (d < 55) continue;
    const g = grupo(medio.lista, e.c, 34);
    const sat = saturacion(g.c);
    const score = g.n * Math.min(1.6, d / 110) * (0.2 + sat) * (0.2 + sat);
    if (!mejor || score > mejor.score) mejor = { ...g, sat, score };
  }
  const minimo = mejor && mejor.sat > 0.28 ? 0.0025 : 0.004;
  const tinta = mejor && mejor.n / medio.total >= minimo ? mejor.c : null;
  return { fondo: bg.c.map(Math.round), tinta: tinta ? tinta.map(Math.round) : null };
}

function histograma(data, W, x0, x1, y0, y1, paso) {
  const bins = new Map();
  let total = 0;
  for (let y = y0; y < y1; y += paso) {
    for (let x = x0; x < x1; x += paso) {
      const i = (y * W + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      let e = bins.get(key);
      if (!e) { e = { n: 0, r: 0, g: 0, b: 0 }; bins.set(key, e); }
      e.n++; e.r += r; e.g += g; e.b += b; total++;
    }
  }
  const lista = [...bins.values()].map((e) => ({ n: e.n, c: [e.r / e.n, e.g / e.n, e.b / e.n] }));
  lista.sort((a, b) => b.n - a.n);
  return { lista, total };
}

/** Agrupa alrededor de un color semilla (los cuantos vecinos del mismo tono). */
function grupo(lista, semilla, radio) {
  let n = 0, r = 0, g = 0, b = 0;
  for (const e of lista) {
    if (dist(e.c, semilla) <= radio) { n += e.n; r += e.c[0] * e.n; g += e.c[1] * e.n; b += e.c[2] * e.n; }
  }
  return { n, c: n ? [r / n, g / n, b / n] : semilla };
}

function saturacion([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return mx ? (mx - mn) / mx : 0;
}

/**
 * Balance de blancos de toda la foto del estante: lleva el blanco más claro (papel,
 * lomos blancos) a blanco, sin exagerar. Se aplica igual a todos los lomos de la foto
 * para que conserven sus colores entre sí.
 */
export function whiteGains(img) {
  const { data, width: W, height: H } = img;
  const paso = Math.max(1, Math.round(Math.sqrt((W * H) / 250000)));
  const neutros = [];
  for (let y = 0; y < H; y += paso) {
    for (let x = 0; x < W; x += paso) {
      const i = (y * W + x) * 4, c = [data[i], data[i + 1], data[i + 2]];
      if (saturacion(c) < 0.16 && Math.max(...c) < 252) neutros.push(c);
    }
  }
  if (neutros.length < 50) return [1, 1, 1];
  neutros.sort((a, b) => (b[0] + b[1] + b[2]) - (a[0] + a[1] + a[2]));
  const top = neutros.slice(0, Math.max(20, Math.round(neutros.length * 0.03)));
  const ref = [0, 1, 2].map((k) => top.reduce((s, c) => s + c[k], 0) / top.length);
  if (Math.min(...ref) < 90) return [1, 1, 1]; // foto sin blancos: no se toca
  return ref.map((v) => Math.max(1, Math.min(1.45, 246 / v)));
}

/** Aplica las ganancias de whiteGains sobre los píxeles (in situ). */
export function applyGains(img, [gr, gg, gb]) {
  const d = img.data;
  if (gr === 1 && gg === 1 && gb === 1) return img;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = Math.min(255, d[i] * gr); d[i + 1] = Math.min(255, d[i + 1] * gg); d[i + 2] = Math.min(255, d[i + 2] * gb);
  }
  return img;
}

export const toHex = (c) => (c ? '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('') : '');
