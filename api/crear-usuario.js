// Crea un usuario (por ejemplo, el primer admin) sin que la contraseña quede en el historial
// ni en pantalla. La contraseña la escribe la persona; no se muestra mientras se teclea.
//
//   node crear-usuario.js                (pregunta usuario, nombre, rol y contraseña)
//   docker compose exec api node crear-usuario.js

const readline = require('readline');
const bcrypt = require('bcryptjs');
const { leerConfig } = require('./config');
const { crearPool, crearTablasBase, migrar } = require('./db');
const { repoUsuarios, contrasenaValida, usuarioValido, COSTO_BCRYPT, ROLES } = require('./auth');

function preguntar(texto, { oculto = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (oculto) {
      rl._writeToOutput = (s) => { if (s.includes(texto)) rl.output.write(s); };
    }
    rl.question(texto, (r) => { rl.close(); if (oculto) process.stdout.write('\n'); resolve(r); });
  });
}

(async () => {
  const cfg = leerConfig();
  const pool = crearPool();
  try {
    await crearTablasBase(pool, cfg);
    await migrar(pool);
    const repo = repoUsuarios(pool, cfg);
    const usuario = (await preguntar('Usuario (sin espacios): ')).trim();
    if (!usuarioValido(usuario)) throw new Error('El usuario debe tener de 3 a 60 caracteres, sin espacios.');
    if (await repo.porLogin(usuario)) throw new Error('Ya existe un usuario con ese nombre.');
    const nombre = (await preguntar('Nombre para mostrar: ')).trim().slice(0, 80);
    const rol = ((await preguntar(`Rol (${ROLES.join(', ')}) [admin]: `)).trim() || 'admin').toLowerCase();
    if (!ROLES.includes(rol)) throw new Error('Rol no válido.');
    const c1 = await preguntar('Contraseña (10 caracteres o más): ', { oculto: true });
    if (!contrasenaValida(c1)) throw new Error('La contraseña debe tener entre 10 y 200 caracteres.');
    const c2 = await preguntar('Repite la contraseña: ', { oculto: true });
    if (c1 !== c2) throw new Error('Las contraseñas no coinciden.');
    const u = await repo.crear({ usuario, nombre, rol, hash: await bcrypt.hash(c1, COSTO_BCRYPT) });
    console.log(`Listo: usuario ${u.usuario} (id ${u.id}, rol ${u.rol}).`);
  } catch (e) {
    console.error(`No se creó el usuario: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
