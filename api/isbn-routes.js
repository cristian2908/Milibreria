// Buscar un libro por ISBN en catálogos abiertos para completar páginas, portada y demás datos.
//
//   GET /api/isbn/:isbn   → { isbn, titulo, subtitulo, autor, editorial, paginas, descripcion,
//                             portada (data URL JPEG/PNG o null), fuente }
//
// La consulta a los catálogos (Open Library y Google Books) y su caché están en catalogo.js.
// Opcional: GOOGLE_BOOKS_API_KEY=... en .env sube el límite de Google Books.

const { isbnValido, limitador } = require('./estanteria-routes');
const { buscarIsbn, buscarIsbnGuardado, aIsbn13 } = require('./catalogo');

module.exports = Object.assign(function isbnRoutes(app, { auth, fetchImpl } = {}) {
  if (!auth) throw new Error('isbn-routes: falta el middleware auth');
  const limite = limitador(30, 60 * 1000); // 30 búsquedas por minuto y usuario

  app.get('/api/isbn/:isbn', auth, limite, async (req, res) => {
    const isbn = isbnValido(req.params.isbn);
    if (!isbn) return res.status(400).json({ error: 'ISBN inválido (revisa los dígitos)', codigo: 'invalido' });
    try {
      const r = await buscarIsbnGuardado(isbn, { fetchImpl: fetchImpl || fetch });
      if (!r.encontrado) {
        return r.error
          ? res.status(502).json({ error: 'No se pudo consultar el catálogo; intenta más tarde', codigo: 'fallo' })
          : res.status(404).json({ error: 'No se encontró ese ISBN en el catálogo', codigo: 'no_encontrado' });
      }
      const { encontrado, error, ...datos } = r;
      res.json(datos);
    } catch (e) {
      console.error('isbn:', e.message);
      res.status(502).json({ error: 'No se pudo consultar el catálogo; intenta más tarde', codigo: 'fallo' });
    }
  });
}, { buscarIsbn, aIsbn13 });
