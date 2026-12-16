// Configuración de la API, leída de variables de entorno (el .env del servidor).
// Nunca se imprime el valor de un secreto: solo si falta o si es demasiado corto.

const path = require('path');

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/i;

function ident(nombre, valor) {
  if (!IDENT.test(valor)) throw new Error(`${nombre} debe ser un nombre de tabla o columna simple (letras, números y _)`);
  return `"${valor}"`;
}

function leerConfig(env = process.env) {
  const secreto = env.JWT_SECRET || '';
  if (secreto.length < 32) {
    throw new Error('JWT_SECRET falta o tiene menos de 32 caracteres. Genera uno con: openssl rand -base64 48');
  }
  const porDefecto = !env.USUARIOS_TABLA && !env.USUARIOS_ID && !env.USUARIOS_LOGIN && !env.USUARIOS_HASH && !env.USUARIOS_ROL;
  const u = {
    tabla: env.USUARIOS_TABLA || 'usuarios',
    id: env.USUARIOS_ID || 'id',
    login: env.USUARIOS_LOGIN || 'usuario',
    hash: env.USUARIOS_HASH || 'password',
    rol: env.USUARIOS_ROL || 'rol',
    // columna con el nombre para mostrar; vacía = se muestra el login
    nombre: env.USUARIOS_NOMBRE ?? (porDefecto ? 'nombre' : ''),
  };
  return {
    puerto: Number(env.PORT) || 3000,
    jwtSecreto: secreto,
    jwtVence: env.JWT_VENCE || '7d',
    trustProxy: env.TRUST_PROXY ?? '1',
    frontendDir: env.FRONTEND_DIR || path.join(__dirname, '..', 'estanteria', 'dist-app'),
    portadasDir: env.PORTADAS_DIR || path.join(__dirname, 'portadas'),
    usuarios: {
      ...u,
      // ya entre comillas para el SQL; validados arriba
      q: {
        tabla: ident('USUARIOS_TABLA', u.tabla),
        id: ident('USUARIOS_ID', u.id),
        login: ident('USUARIOS_LOGIN', u.login),
        hash: ident('USUARIOS_HASH', u.hash),
        rol: ident('USUARIOS_ROL', u.rol),
        nombre: u.nombre ? ident('USUARIOS_NOMBRE', u.nombre) : null,
      },
      porDefecto,
    },
    // valor guardado en la base → rol de la app (admin, editor o lector)
    roles: {
      admin: env.ROL_ADMIN || 'admin',
      editor: env.ROL_EDITOR || 'editor',
      lector: env.ROL_LECTOR || 'lector',
    },
  };
}

module.exports = { leerConfig, IDENT };
