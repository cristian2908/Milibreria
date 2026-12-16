-- Lomo tal como se ve en la foto del estante: imagen recortada y color del título.
-- (color_lomo ya existe desde 002 y guarda el color de fondo del lomo)
ALTER TABLE libros ADD COLUMN IF NOT EXISTS lomo_url    TEXT DEFAULT '';
ALTER TABLE libros ADD COLUMN IF NOT EXISTS color_tinta TEXT DEFAULT '';
