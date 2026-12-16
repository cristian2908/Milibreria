// Conexión a PostgreSQL y preparación de la base al arrancar.
// Todo es seguro de repetir: crea solo lo que falta y nunca borra datos.

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

function crearPool(env = process.env) {
  // DATABASE_URL o las variables de siempre del docker-compose
  if (env.DATABASE_URL) return new Pool({ connectionString: env.DATABASE_URL, max: 10 });
  return new Pool({
    host: env.PGHOST || env.DB_HOST || 'db',
    port: Number(env.PGPORT || env.DB_PORT) || 5432,
    user: env.PGUSER || env.POSTGRES_USER,
    password: env.PGPASSWORD || env.POSTGRES_PASSWORD,
    database: env.PGDATABASE || env.POSTGRES_DB,
    max: 10,
  });
}

async function tablaExiste(pool, nombre) {
  const { rows } = await pool.query('SELECT to_regclass($1) IS NOT NULL AS hay', [`public."${nombre}"`]);
  return rows[0].hay;
}

/**
 * Instalación nueva: crea las tablas base. Instalación existente: no toca nada.
 * Si se configuró una tabla de usuarios propia y no existe, se detiene con un error claro
 * (así nunca se crea una tabla vacía al lado de la real).
 */
async function crearTablasBase(pool, cfg) {
  const u = cfg.usuarios;
  if (!(await tablaExiste(pool, u.tabla))) {
    if (!u.porDefecto) {
      throw new Error(`No existe la tabla de usuarios "${u.tabla}". Revisa USUARIOS_TABLA en el .env.`);
    }
    await pool.query(`
      CREATE TABLE usuarios (
        id         SERIAL PRIMARY KEY,
        usuario    TEXT NOT NULL,
        nombre     TEXT NOT NULL DEFAULT '',
        password   TEXT NOT NULL,
        rol        TEXT NOT NULL DEFAULT 'lector',
        creado_en  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX usuarios_usuario_unico ON usuarios (lower(usuario));
    `);
    console.log('Se creó la tabla usuarios (instalación nueva).');
  }
  if (!(await tablaExiste(pool, 'libros'))) {
    await pool.query(`
      CREATE TABLE libros (
        id          SERIAL PRIMARY KEY,
        usuario_id  INTEGER NOT NULL,
        titulo      TEXT NOT NULL,
        autor       TEXT DEFAULT '',
        quien       TEXT DEFAULT '',
        prio        TEXT DEFAULT '',
        genero      TEXT DEFAULT '',
        nota        TEXT DEFAULT '',
        comprado    BOOLEAN DEFAULT false,
        fecha       TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX libros_usuario_idx ON libros (usuario_id);
    `);
    console.log('Se creó la tabla libros (instalación nueva).');
  }
}

/** Corre migrations/*.sql en orden. Todas usan IF NOT EXISTS, así que repetirlas no cambia nada. */
async function migrar(pool, dir = path.join(__dirname, 'migrations')) {
  const archivos = fs.readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  for (const f of archivos) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    const cliente = await pool.connect();
    try {
      await cliente.query('BEGIN');
      await cliente.query(sql);
      await cliente.query('COMMIT');
    } catch (e) {
      await cliente.query('ROLLBACK').catch(() => {});
      throw new Error(`La migración ${f} falló: ${e.message}`);
    } finally {
      cliente.release();
    }
  }
  return archivos;
}

module.exports = { crearPool, tablaExiste, crearTablasBase, migrar };
