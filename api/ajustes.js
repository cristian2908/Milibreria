// Ajustes que el administrador cambia desde la app (tabla «ajustes»), con una caché corta.

function crearAjustes(pool) {
  const cache = new Map();
  return {
    async leer(clave, porDefecto) {
      const c = cache.get(clave);
      if (c && Date.now() - c.t < 10000) return c.v;
      const { rows } = await pool.query('SELECT valor FROM ajustes WHERE clave = $1', [clave]);
      const v = rows[0] ? rows[0].valor : porDefecto;
      cache.set(clave, { t: Date.now(), v });
      return v;
    },
    async guardar(clave, valor) {
      await pool.query(
        `INSERT INTO ajustes (clave, valor, cambiado_en) VALUES ($1, $2, now())
         ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, cambiado_en = now()`,
        [clave, JSON.stringify(valor)]
      );
      cache.delete(clave);
    },
  };
}

module.exports = { crearAjustes };
