-- Quién subió cada foto y cuánto pesa: sirve para el tope de espacio por usuario y para borrar
-- las que ningún libro usa. Las fotos anteriores a esta tabla no aparecen aquí y no se limpian solas.
CREATE TABLE IF NOT EXISTS fotos (
  nombre      TEXT PRIMARY KEY,
  usuario_id  INTEGER NOT NULL,
  bytes       INTEGER NOT NULL,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fotos_usuario_idx ON fotos (usuario_id);
