// Limpieza de la lectura de lomos (sin base de datos).
const test = require('node:test');
const assert = require('node:assert/strict');
const { limpiarLomos, enLomo } = require('../estanteria-routes');

test('autor y editorial que no están impresos en el lomo se descartan', () => {
  const { libros } = limpiarLomos({ libros: [
    { titulo: 'El túnel', autor: 'Ernesto Sabato', editorial: 'Seix Barral', texto_lomo: 'EL TUNEL', legible: 'si' },
  ] });
  assert.equal(libros[0].titulo, 'El túnel');
  assert.equal(libros[0].autor, null);
  assert.equal(libros[0].editorial, null);
  assert.equal(libros[0].revisar, false);
});

test('título que no coincide con el lomo queda para revisar', () => {
  const { libros } = limpiarLomos({ libros: [{ titulo: 'Rayuela', texto_lomo: 'Julio Cortázar', legible: 'si' }] });
  assert.equal(libros[0].revisar, true);
  assert.equal(libros[0].legible, 'parcial');
});

test('lomos ilegibles no traen título y el conteo nunca es menor a la lista', () => {
  const r = limpiarLomos({ libros: [{ titulo: 'Algo', legible: 'no', texto_lomo: '' }, { titulo: null }], lomos_contados: 1 });
  assert.equal(r.libros[0].titulo, null);
  assert.equal(r.libros[1].legible, 'no');
  assert.equal(r.lomos_contados, 2);
});

test('enLomo ignora tildes y mayúsculas', () => {
  assert.ok(enLomo('Gabriel García Márquez', 'GABRIEL GARCIA MARQUEZ · Cien años de soledad'));
  assert.ok(!enLomo('Gabriel García Márquez', 'Cien años de soledad'));
});

test('caja de un lomo delgado se conserva', () => {
  const { libros } = limpiarLomos({ libros: [{ titulo: 'X', texto_lomo: 'X', caja: { x: 0.5, y: 0.1, w: 0.01, h: 0.8 } }] });
  assert.deepEqual(libros[0].caja, { x: 0.5, y: 0.1, w: 0.01, h: 0.8 });
});
