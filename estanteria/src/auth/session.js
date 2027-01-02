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
export const guardarPerfilApi = (d) => api('/yo', { metodo: 'PUT', body: d });
/** Al cambiar la contraseña se cierran las demás sesiones; esta sigue con el token nuevo. */
export async function cambiarContrasenaApi(actual, nueva) {
  const r = await api('/yo/contrasena', { metodo: 'POST', body: { actual, nueva } });
  if (r?.token) setToken(r.token);
  return r;
}
export const usuariosApi = {
  lista: () => api('/usuarios'),
  crear: (d) => api('/usuarios', { metodo: 'POST', body: d }),
  cambiar: (id, d) => api(`/usuarios/${encodeURIComponent(id)}`, { metodo: 'PATCH', body: d }),
  borrar: (id) => api(`/usuarios/${encodeURIComponent(id)}`, { metodo: 'DELETE' }),
  aprobar: (id, rol) => api(`/usuarios/${encodeURIComponent(id)}/aprobar`, { metodo: 'POST', body: { rol } }),
  rechazar: (id) => api(`/usuarios/${encodeURIComponent(id)}/rechazar`, { metodo: 'POST', body: {} }),
};

/** Sin sesión: pedir cuenta, verificar el correo y recuperar la contraseña. */
export const cuentaApi = {
  estado: () => api('/registro/estado', { token: '' }),
  registrar: (d) => api('/registro', { metodo: 'POST', body: d, token: '' }),
  verificar: (correo, codigo) => api('/registro/verificar', { metodo: 'POST', body: { correo, codigo }, token: '' }),
  reenviar: (correo) => api('/registro/reenviar', { metodo: 'POST', body: { correo }, token: '' }),
  olvido: (correo) => api('/clave/olvido', { metodo: 'POST', body: { correo }, token: '' }),
  restablecer: (correo, codigo, nueva) => api('/clave/restablecer', { metodo: 'POST', body: { correo, codigo, nueva }, token: '' }),
};

const qs = (p = {}) => new URLSearchParams(Object.entries(p).filter(([, v]) => v !== '' && v != null)).toString();

/** Panel del administrador. */
export const adminApi = {
  libros: (p) => api(`/admin/libros?${qs(p)}`),
  editarLibro: (id, d) => api(`/admin/libros/${encodeURIComponent(id)}`, { metodo: 'PUT', body: d }),
  borrarLibro: (id) => api(`/admin/libros/${encodeURIComponent(id)}`, { metodo: 'DELETE' }),
  actividad: (p) => api(`/admin/actividad?${qs(p)}`),
  uso: () => api('/admin/uso'),
  ajustes: () => api('/admin/ajustes'),
  guardarAjustes: (d) => api('/admin/ajustes', { metodo: 'PUT', body: d }),
  /** Descarga un archivo de la API (con la sesión) con el nombre que da el servidor. */
  async descargar(ruta, p) {
    let res;
    try { res = await fetch(`${API}${ruta}?${qs(p)}`, { headers: { Authorization: `Bearer ${getToken()}` } }); }
    catch { throw new ErrorApi('sin conexión', { codigo: 'red' }); }
    if (!res.ok) {
      avisarSiVencida(res);
      let d = null; try { d = await res.json(); } catch {}
      throw new ErrorApi(d?.error || `Error ${res.status}`, { status: res.status, codigo: d?.codigo || '', espera: Number(res.headers.get('retry-after')) || 0 });
    }
    const nombre = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'mi-biblioteca';
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return nombre;
  },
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
  if (e?.codigo === 'pendiente') return t('auth.pending');
  if (e?.codigo === 'inactiva' || e?.codigo === 'cuenta_inactiva') return t('auth.inactive');
  if (e?.status >= 500) return t('auth.serverError');
  return e?.message || t('auth.serverError');
}
