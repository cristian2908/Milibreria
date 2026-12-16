// Sesión con la API de Mi Biblioteca: token, llamadas y aviso de sesión vencida.
// El token se guarda con la misma clave que usaba la app vieja ('token').

const API = import.meta.env.VITE_API_URL || '/api';
const CLAVE = 'token';
export const EVENTO_VENCIDA = 'mb:sesion-vencida';

export function getToken() {
  try { return localStorage.getItem(CLAVE) || ''; } catch { return ''; }
}

export function setToken(t) {
  try { if (t) localStorage.setItem(CLAVE, t); else localStorage.removeItem(CLAVE); } catch {}
}

/** Si la API responde 401 con un token puesto, la sesión venció: la app vuelve al login. */
export function avisarSiVencida(res) {
  if (res.status === 401 && getToken()) window.dispatchEvent(new CustomEvent(EVENTO_VENCIDA));
  return res;
}

export class ErrorApi extends Error {
  constructor(mensaje, { status = 0, codigo = '', espera = 0 } = {}) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    this.espera = espera;
  }
}

export async function api(ruta, { metodo = 'GET', body, token = getToken() } = {}) {
  let res;
  try {
    res = await fetch(API + ruta, {
      method: metodo,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ErrorApi('sin conexión', { codigo: 'red' });
  }
  let datos = null;
  try { datos = await res.json(); } catch {}
  if (!res.ok) {
    if (token) avisarSiVencida(res);
    throw new ErrorApi(datos?.error || `Error ${res.status}`, {
      status: res.status, codigo: datos?.codigo || '', espera: Number(res.headers.get('retry-after')) || 0,
    });
  }
  return datos;
}

export const entrarApi = (usuario, contrasena) => api('/login', { metodo: 'POST', body: { usuario, contrasena }, token: '' });
export const yoApi = () => api('/yo');
export const cambiarContrasenaApi = (actual, nueva) => api('/yo/contrasena', { metodo: 'POST', body: { actual, nueva } });
export const usuariosApi = {
  lista: () => api('/usuarios'),
  crear: (d) => api('/usuarios', { metodo: 'POST', body: d }),
  cambiar: (id, d) => api(`/usuarios/${encodeURIComponent(id)}`, { metodo: 'PATCH', body: d }),
  borrar: (id) => api(`/usuarios/${encodeURIComponent(id)}`, { metodo: 'DELETE' }),
};

/** Contraseña temporal fácil de dictar: sin 0/O, 1/l/I. */
export function contrasenaTemporal(largo = 14) {
  const letras = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = new Uint32Array(largo);
  crypto.getRandomValues(r);
  return Array.from(r, (n) => letras[n % letras.length]).join('');
}

/** Mensaje de error para mostrar, según el código que manda la API. */
export function mensajeError(e, t) {
  if (e?.codigo === 'red') return t('auth.offline');
  if (e?.codigo === 'rate_limited') return t('auth.wait', { s: e.espera || 60 });
  if (e?.codigo === 'credenciales') return t('auth.bad');
  if (e?.status >= 500) return t('auth.serverError');
  return e?.message || t('auth.serverError');
}
