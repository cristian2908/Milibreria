-- Mi Biblioteca · Lista de deseos y ciudad de cada persona
-- Seguro de ejecutar varias veces (IF NOT EXISTS). No cambia los libros que ya están.

-- Un deseo es un libro que la persona aún no tiene: va en su lista, no en la estantería.
-- Se usan también quien (quién lo recomendó), prio (alta, media, baja) y nota (por qué).
-- No se reutiliza `comprado`: vale false en todos los libros que ya están en la estantería.
ALTER TABLE libros  ADD COLUMN IF NOT EXISTS deseo  BOOLEAN NOT NULL DEFAULT false;

-- Ciudad de la persona: opcional y, por ahora, solo informativa.
ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS ciudad TEXT;
