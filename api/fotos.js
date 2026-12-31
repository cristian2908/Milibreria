// Espacio de las fotos subidas: tope por usuario y borrado de las que ya no usa ningún libro.

const fs = require('fs/promises');
const path = require('path');

const CAMPOS = ['portada_url', 'contraportada_url', 'lomo_url'];

function crearFotos(pool, { dir, url = '/portadas', topeMb = 500 }) {
  const base = `${url.replace(/\/$/, '')}/`;
  const tope = topeMb * 1024 * 1024;
  /** Nombre del archivo si la dirección es de una foto propia; null si no. */
  const nombreDe = (u) => {
    const n = typeof u === 'string' && u.startsWith(base) ? u.slice(base.length) : '';
    return /^\w[\w.-]*$/.test(n) ? n : null;
  };

  async function enUso(nombre) {
    const { rows } = await pool.query(
      `SELECT 1 FROM libros WHERE ${CAMPOS.map((c) => `${c} = $1`).join(' OR ')} LIMIT 1`, [base + nombre]
    );
    return rows.length > 0;
  }

  /** Borra el archivo solo si ningún libro (de nadie) lo usa. */
  async function borrarSiSobra(nombre) {
    if (await enUso(nombre)) return false;
    await fs.rm(path.join(dir, nombre), { force: true });
    await pool.query('DELETE FROM fotos WHERE nombre = $1', [nombre]);
    return true;
  }

  return {
    /** ¿Cabe otra foto de ese tamaño? */
    async cabe(usuarioId, bytes) {
      const { rows } = await pool.query('SELECT COALESCE(sum(bytes), 0)::bigint AS total FROM fotos WHERE usuario_id = $1', [usuarioId]);
      return Number(rows[0].total) + bytes <= tope;
    },
    anotar: (nombre, usuarioId, bytes) =>
      pool.query('INSERT INTO fotos (nombre, usuario_id, bytes) VALUES ($1, $2, $3)', [nombre, usuarioId, bytes]),
    /** Después de borrar un libro. Un fallo aquí no deshace el borrado del libro. */
    async borrarDeLibro(libro) {
      for (const n of new Set(CAMPOS.map((c) => nombreDe(libro?.[c])).filter(Boolean))) {
        await borrarSiSobra(n).catch((e) => console.error('borrar foto:', e.message));
      }
    },
    /** Fotos anotadas hace más de un día que ningún libro usa (subidas sin guardar o reemplazadas). */
    async limpiar() {
      try {
        const { rows } = await pool.query("SELECT nombre FROM fotos WHERE creado_en < now() - interval '1 day'");
        for (const { nombre } of rows) await borrarSiSobra(nombre);
      } catch (e) { console.error('limpiar fotos:', e.message); }
    },
  };
}

module.exports = { crearFotos };
