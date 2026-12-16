// Extrae el JSON de la respuesta de la IA, aunque venga envuelto en ```json ... ```
// o cortado por el límite de tokens (se cierra lo abierto y se conserva lo completo).
// Copia en api/estanteria-routes.js (extraerJson) — mantener iguales.

export function extraerJson(text) {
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
