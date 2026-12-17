-- Cuentas: datos extra de cada usuario sin tocar su tabla (que puede ser la del servidor viejo).
-- Un usuario sin fila aquí es una cuenta antigua: activa y sin correo.
CREATE TABLE IF NOT EXISTS cuentas (
  usuario_id         INTEGER PRIMARY KEY,
  correo             TEXT,
  correo_verificado  BOOLEAN NOT NULL DEFAULT false,
  estado             TEXT NOT NULL DEFAULT 'activo'
                     CHECK (estado IN ('activo', 'pendiente', 'rechazado', 'bloqueado')),
  acepto_datos_en    TIMESTAMPTZ,          -- autorización de tratamiento de datos (Ley 1581 de 2012)
  creado_en          TIMESTAMPTZ NOT NULL DEFAULT now(),
  ultimo_acceso      TIMESTAMPTZ,
  sesiones_desde     TIMESTAMPTZ           -- las sesiones abiertas antes de esta hora dejan de valer
);
CREATE UNIQUE INDEX IF NOT EXISTS cuentas_correo_unico ON cuentas (lower(correo)) WHERE correo IS NOT NULL;
CREATE INDEX IF NOT EXISTS cuentas_estado_idx ON cuentas (estado);

-- Códigos de un solo uso enviados por correo. Se guarda solo su huella (HMAC), nunca el código.
CREATE TABLE IF NOT EXISTS codigos_correo (
  id           BIGSERIAL PRIMARY KEY,
  usuario_id   INTEGER NOT NULL,
  proposito    TEXT NOT NULL CHECK (proposito IN ('verificar', 'restablecer')),
  huella       TEXT NOT NULL,
  vence_en     TIMESTAMPTZ NOT NULL,
  intentos     INTEGER NOT NULL DEFAULT 0,
  usado_en     TIMESTAMPTZ,
  creado_en    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS codigos_correo_usuario_idx ON codigos_correo (usuario_id, proposito, creado_en DESC);

-- Registro de actividad: quién hizo qué y cuándo. La app solo agrega filas; se borran solas
-- después de ACTIVIDAD_DIAS (365 por defecto). Nunca guarda contraseñas, tokens ni códigos.
CREATE TABLE IF NOT EXISTS actividad (
  id          BIGSERIAL PRIMARY KEY,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now(),
  usuario_id  INTEGER,
  usuario     TEXT,                 -- el nombre de usuario de ese momento (queda aunque se borre la cuenta)
  accion      TEXT NOT NULL,
  objeto      TEXT,
  objeto_id   TEXT,
  detalle     JSONB,
  ip          TEXT,
  agente      TEXT
);
CREATE INDEX IF NOT EXISTS actividad_fecha_idx ON actividad (creado_en DESC);
CREATE INDEX IF NOT EXISTS actividad_usuario_idx ON actividad (usuario_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS actividad_accion_idx ON actividad (accion, creado_en DESC);

-- Ajustes que el administrador cambia desde la app (p. ej. si el registro está abierto)
CREATE TABLE IF NOT EXISTS ajustes (
  clave      TEXT PRIMARY KEY,
  valor      JSONB NOT NULL,
  cambiado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
