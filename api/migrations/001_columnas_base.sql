-- Mi Biblioteca · columnas que la app usa y que una base vieja podría no tener.
-- Seguro de ejecutar varias veces (IF NOT EXISTS): no cambia columnas que ya existen.

ALTER TABLE libros ADD COLUMN IF NOT EXISTS autor     TEXT DEFAULT '';
ALTER TABLE libros ADD COLUMN IF NOT EXISTS quien     TEXT DEFAULT '';
ALTER TABLE libros ADD COLUMN IF NOT EXISTS prio      TEXT DEFAULT '';
ALTER TABLE libros ADD COLUMN IF NOT EXISTS genero    TEXT DEFAULT '';
ALTER TABLE libros ADD COLUMN IF NOT EXISTS nota      TEXT DEFAULT '';
ALTER TABLE libros ADD COLUMN IF NOT EXISTS comprado  BOOLEAN DEFAULT false;
ALTER TABLE libros ADD COLUMN IF NOT EXISTS via_foto  BOOLEAN DEFAULT false;   -- se agregó leyendo fotos con IA
ALTER TABLE libros ADD COLUMN IF NOT EXISTS fecha     TIMESTAMPTZ DEFAULT now();

CREATE INDEX IF NOT EXISTS libros_usuario_idx ON libros (usuario_id);
