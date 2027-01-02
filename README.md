# Mi Biblioteca

> **Estado del repositorio (dic 2026):** contiene la **app completa nueva**: API con inicio de
> sesión y 3 roles (`api/server.js`), el frontend con la estantería 3D (`estanteria/`) y la
> guía para reemplazar la app vieja del servidor usando la misma base y los mismos usuarios
> (`MIGRAR.md`). El código de la app vieja no está aquí.
>
> Secretos: la configuración va en un `.env` que **no** se sube (ver `.env.example`).

## App completa (inicio de sesión + estantería)

```
api/server.js            API, inicio de sesión y frontend en un solo proceso (puerto 3000)
api/auth.js              login con bcrypt y JWT, límite de intentos fallidos, roles admin/editor/lector
api/usuarios-routes.js   administrar usuarios (solo admin)
api/libros-routes.js     ver, editar y borrar solo los libros propios
api/crear-usuario.js     crear una cuenta desde la consola (la contraseña no se ve al escribirla)
api/test/                pruebas con PostgreSQL de verdad
estanteria/src/auth/     pantalla de inicio de sesión, cambiar contraseña y usuarios
Dockerfile               imagen con todo (frontend compilado + API)
docker-compose.app.yml   ejemplo para correrla al lado de la app vieja
MIGRAR.md                guía para Claude Code en el servidor
```

- **Usuarios:** se reusa la tabla del servidor (nombres configurables en `.env`). Cada persona
  tiene su propia estantería. Admin administra usuarios; editor agrega y edita sus libros;
  lector solo ve.
- **Probar en tu computador:**
  ```bash
  cd estanteria && npm install && npm run build:app
  cd ../api && npm install
  cp ../.env.example .env   # completa DATABASE_URL o POSTGRES_* y JWT_SECRET
  node --env-file=.env crear-usuario.js
  node --env-file=.env server.js        # http://localhost:3000
  ```
- **Pruebas:** `cd api && TEST_PG_ADMIN_URL=postgres://postgres@localhost:5432/postgres npm test`
  (crea y borra bases temporales `mb_test_*`).

Actualización de Mi Biblioteca: una estantería interactiva donde cada libro sale del
estante, gira hacia ti, muestra portada y contraportada y vuelve a su sitio.
Fase 1 = animación y calidad visual. Sin Ruby ni código del repo de referencia:
componentes React reutilizables (ver `NOTICE.md`).

## Cuentas, maestro y actividad (admin)

- **Pedir cuenta:** si el admin abre el registro (Usuarios → «Recibir solicitudes de cuenta»),
  la pantalla de entrada muestra «Crear una cuenta». La persona confirma su correo con un código
  y su cuenta espera la aprobación del admin. Se entra con el usuario o con el correo.
- **¿Olvidaste tu contraseña?:** código de 6 números al correo (necesita SMTP, ver `.env.example`).
- **Usuarios:** aprobar o rechazar solicitudes, rol, correo, bloquear y desbloquear, contraseña
  temporal, último ingreso y cuántos libros tiene cada quien.
- **Mi perfil:** cada persona puede escribir su ciudad (opcional; la ven ella y el admin). Por
  ahora es solo un dato.
- **Maestro de libros:** todos los libros de la base del servidor, con búsqueda, filtros,
  edición, cambio de dueño y borrado. Exporta a CSV (Excel en español) o a una copia JSON.
- **Actividad y uso:** cifras de uso, gráfico de 30 días y el registro de actividad con filtros
  y exportación a CSV.

La revisión de seguridad está en `SEGURIDAD.md` («Cuentas, maestro y actividad») y el
despliegue en `MIGRAR.md` (parte D).

## Copias de seguridad

`scripts/copia-base.sh` saca cada día la base (con `pg_dump` dentro del contenedor, sin escribir
contraseñas) y las fotos, revisa que la copia esté completa y guarda 14 diarias, 8 semanales y
6 mensuales. `scripts/probar-copia.sh` la restaura en una base aparte para comprobar que sirve.
Cómo activarlas en el servidor: `COPIAS.md` («Sigue COPIAS.md» en Claude Code).

## Qué hay

```
estanteria/                 Frontend React + Vite
  src/bookshelf/            ← componentes reutilizables
    Bookshelf.jsx           estante en filas del ancho del cuadro, selección única, Esc para cerrar
    Book3D.jsx              libro de 5 caras + máquina de estados de la animación
    geometry.js             alto por relación de aspecto, grosor no lineal por páginas
    color.js                color del lomo desde la portada + texto legible (WCAG)
    useCoverInfo.js         carga portadas, lee proporción y color
    status.js               formatos y estados de lectura (etiquetas y colores)
  src/i18n.jsx              idiomas (es/en): textos y nombres de categorías
  src/prefs.jsx             apariencia: fondo oscuro/claro y fuente clásica/editorial
  src/components/FloatMenu.jsx      barra y paneles flotantes (genéricos)
  src/components/FloatControls.jsx  contenido del menú flotante: filtros, categorías, orden, menú
  src/search.js             categorías base, búsqueda sin tildes, filtros y orden
  src/store/cloud.js        prototipo en la nube: base de datos + fotos del artifact
  src/components/CategoryPicker.jsx  asignar y crear categorías
    bookshelf.css
  src/api/libros.js         adaptador fila PostgreSQL ↔ libro, crear/editar/eliminar
  src/components/AddBookSheet.jsx  hoja "Agregar libro" (manual y con fotos)
  src/scan/                 recorte/reducción de fotos, instrucción y lectura con IA
  src/data/                 libros y portadas de demostración
api/
  migrations/002_estanteria.sql   portada, páginas, descripción, color de lomo
  migrations/003_coleccion.sql    formato, estado de lectura, nota de resumen
  migrations/004_agregar_con_fotos.sql  contraportada, ISBN, editorial
  migrations/005_notas.sql        lista de notas (JSONB) para el interior
  migrations/006_categorias.sql   categorías TEXT[] (+ migra `genero`), índice GIN
  estanteria-routes.js            subir fotos, leerlas con IA, crear libro (con límites de uso)
  CAMBIOS-index.md                qué tocar en api/index.js y Nginx
docs/CLAUDE-estanteria.md   bloque para añadir a tu CLAUDE.md
DESPLIEGUE.md               guía para Claude Code en el servidor: instalar la estantería
SEGURIDAD.md                guía para Claude Code en el servidor: revisar los 20 puntos de seguridad
```

## Menú flotante

Una barra oscura en forma de píldora flota abajo al centro, con cinco botones, cada uno con su
nombre visible bajo el icono. Al bajar por la página se esconde para no tapar los libros y vuelve
al subir, al llegar al final o al llegar a ella con el teclado:

| Icono | Qué hace |
|---|---|
| Lupa | Sube al buscador y lo enfoca |
| Deslizadores | **Filtros**: buscar en, formato y lectura (con conteos) |
| Etiqueta | **Categorías**: varias a la vez, con conteo y **Listo** |
| Flechas | **Orden**: estante, título, autor, páginas, leyendo primero |
| ☰ | **Menú**: fondo claro (interruptor), fuente, idioma y agregar libro |

Cada botón abre un panel flotante redondeado sobre la barra, con un piquito que
señala el botón. Un punto rojo marca los grupos con filtros activos; Categorías
muestra cuántas hay elegidas. Los filtros activos aparecen también bajo el buscador
como fichas con ×. Los paneles se cierran con Esc, tocando fuera o con la ×.

## Apariencia: fondo, fuente e idioma

En **☰ Menú**:

- **Fondo claro**: oscuro (por defecto) o claro. Cambia fondo, tarjetas, la pared y
  la madera del estante; las caras de los libros conservan sus colores. La barra y los
  paneles flotantes son oscuros en ambos temas.
- **Fuente**: **Clásica** (Fraunces + IBM Plex Sans) o **Editorial**
  (Libre Baskerville + Source Sans 3).
- **Idioma**: Español / English.

Las tres preferencias se guardan en este navegador (`mi-biblioteca.tema`,
`mi-biblioteca.fuente`, `mi-biblioteca.idioma`). Un script en `index.html` aplica tema
y fuente antes de pintar para que no haya destello. Los colores salen de variables CSS
en `src/app.css` (`:root` = oscuro, `[data-theme="claro"]` = claro, `--fl-*` = menú
flotante) y las fuentes de `--bs-serif / --bs-sans / --bs-cond` (`[data-font="editorial"]`).

## Idioma (Español / English)

Cambia toda la interfaz, incluidos el texto del libro en 3D (Resumen/Summary,
Notas/Notes, págs./pp.) y las etiquetas de accesibilidad. La primera vez se elige
según el idioma del dispositivo.

- Textos: `src/i18n.jsx` (diccionarios `es` y `en`, `useI18n()` → `t(clave, vars)`).
  Para agregar un idioma, copia el bloque `en`, tradúcelo y añádelo a `LANGS` y `DICTS`.
- Las **categorías de base** se guardan en español y se muestran traducidas
  (Diseño → Design…). El buscador las encuentra con cualquiera de los dos nombres.
  Las categorías que tú crees se muestran tal como las escribiste.
- La lectura por fotos escribe la **descripción en el idioma elegido**.
- Tus datos (títulos, resúmenes, notas) no se traducen.

## Prototipo funcional en la nube (artifact de Claude)

La versión publicada guarda todo en la base de datos del artifact y las fotos en su
almacén de imágenes. Se sincroniza entre el celular y el computador.

- `src/store/cloud.js`: un documento por libro en `libros/<id>`. Las fotos se suben
  con `assets.upload()` y en el documento queda solo su id (`coverAsset`,
  `backAsset`), que se sirve en `/_blob/<id>`. Los libros de ejemplo guardan la
  receta de su portada (`coverSpec`), no la imagen.
- Reglas: cualquiera con acceso al enlace **lee**; solo el dueño y los Editores
  **escriben** (`{ path: "", read: "view", write: "admin" }`). Los demás ven la
  estantería en solo lectura: buscan, filtran y abren libros, pero no editan.
- Escrituras: una a la vez por libro, juntando cambios seguidos. Los cambios aún
  no confirmados se muestran de inmediato, sin saltos en la nota mientras escribes.
- Estantería vacía: "Agregar mi primer libro" o "Cargar 10 libros de ejemplo".
  Luego, "Quitar ejemplos" los borra todos de una vez.
- Libros agregados antes en la vista previa (guardados en el navegador): aparece
  "Subir a la nube".
- Si la base no responde en 10 s, se avisa que los datos pueden estar
  desactualizados. Sin acceso a la base, la página funciona en modo local, en
  este navegador.
- Abierta fuera de Claude (`npm run dev`), la app usa el modo local o la API
  (`VITE_SOURCE=api`).

## Categorías y búsqueda

- **Categorías:** cada libro puede tener varias. Hay nueve de base (Diseño, UX e
  interacción, Tipografía y retícula, Color, Sostenibilidad, Biomimética, Arte y
  cultura visual, Materiales y procesos, Referencia). Se crean nuevas con "＋ Nueva"
  en el panel del libro o al agregarlo. Al leer las fotos, Claude sugiere de 1 a 3
  categorías entre las existentes, y las sugerencias quedan marcadas con borde
  punteado.
- **Buscador:** encuentra por título, autor, categoría, editorial, ISBN, descripción,
  resumen y notas. No distingue tildes ni mayúsculas ("diseno" encuentra "Diseño").
  Si escribes varias palabras, deben aparecer todas. Con "En:" se limita a Título,
  Autor, Categoría o Notas.
- **Resultados:** debajo del buscador aparece la lista de coincidencias con el
  fragmento donde se encontró, por ejemplo "Nota p. 38: …golfo de ejecución…". Al
  tocar una, el estante va al libro y lo saca.
- **Mover libros:** el botón «Mover libros» abre la estantería con los lomos de frente. Arrastra
  un libro con el mouse o el dedo, o elígelo y usa las flechas; «Guardar orden» lo deja así
  (`orden_estante`) y «Cancelar» no cambia nada.
- **Deseos:** pestaña con los libros que quieres o te recomendaron: quién, por qué, prioridad y
  carátula opcional. «Ya lo tengo» lo pasa al final de la estantería. Un deseo es un libro con
  `deseo = true` (no usa `comprado`) y no cuenta en los totales.
- **Filtros combinables:** categorías (si eliges varias, deben estar todas) + formato
  + estado de lectura. Orden: estante, título, autor, más páginas o leyendo primero.
  "Limpiar" quita todo.
- Las categorías del libro aparecen en el panel (al tocarlas se filtra por esa
  categoría) y en la página de Resumen del interior.

## Interior del libro

Tercera vista: **Portada → Interior → Contraportada**. La portada gira sobre su
bisagra (el lomo) hasta abrirse por completo y el libro se centra como doble
página, con el zoom ajustado para que quepa en el ancho de la pantalla.

- **Página izquierda (cara interna de la portada): Resumen.** Es tu resumen
  (`nota_resumen`). Si no hay, se muestra la descripción. Abajo van el formato y el
  estado de lectura.
- **Página derecha (primera hoja): Notas.** Es la lista de notas, cada una con página
  opcional ("p. 38"), sobre papel rayado.

Las notas se agregan y se borran desde el panel, en la línea "Pág. + texto + Añadir".
El panel tiene botones Estante / Portada / Interior / Contraportada para ir directo a
cualquier vista. El libro arma la ruta física solo: por ejemplo, para ir de la
contraportada al interior gira primero a la portada y después la abre.

## Agregar libros

Botón **Agregar** en el encabezado → hoja con tres pestañas:

- **Con fotos:** foto de la portada (obligatoria) y de la contraportada (opcional),
  con la cámara del celular.
  1. **Recorte automático con OpenCV** (en el navegador, sin enviar nada): al elegir
     cada foto se busca el libro, se recorta y se **endereza la perspectiva**. Si no hay
     bordes claros (por ejemplo, una foto ya recortada), se deja la foto completa. El
     recorte se puede desactivar.
  2. **«Leer con IA»**: un modelo de visión lee las fotos ya recortadas y
     llena título, autor, editorial, ISBN, páginas y un resumen de la contraportada.
     También devuelve todo el texto que vio («Texto leído de las fotos»). Con ese texto
     se valida el **ISBN por su dígito de control** y se completan las páginas si
     estaban impresas.
  Todo queda editable antes de guardar.
- **Estante:** una sola foto del estante con los lomos de frente agrega **varios libros a la vez**.
  1. La IA lee cada lomo (título, autor, editorial) y devuelve dónde está en la foto.
  2. En el navegador se ajustan los bordes de cada lomo a la foto, se corrige el balance
     de blancos de la foto completa y se **recorta el lomo tal como se ve**. De ese recorte
     salen el color de fondo y el color del título (`scan/lomos.js`).
  3. Lista para revisar: cada lomo con su miniatura y sus colores, títulos editables, los que
     ya están en la biblioteca vienen desmarcados. «Agregar N libros» los guarda uno a uno.
  En la estantería, el lomo muestra la **foto real** (su proporción define el grosor) y, si no
  hay portada, la portada se dibuja con los colores del lomo. En el servidor se guardan en
  `lomo_url`, `color_lomo` y `color_tinta` (migración 007).
- **Manual:** formulario con los mismos campos; portada y contraportada opcionales
  desde la galería.

Al guardar, el libro entra al final del estante, el estante se desliza hasta él y lo
saca para mostrar la portada. La portada define el alto y el color del lomo, y las
páginas definen el grosor. Si hay foto de contraportada, aparece de fondo en la cara
trasera del libro, detrás de tu nota. Los libros agregados se pueden eliminar desde
el panel.

### Recorte automático (OpenCV.js)

`estanteria/src/scan/cvcrop.js`. OpenCV.js 5 (`@techstark/opencv-js`, 13 MB; 3,8 MB
comprimido) se descarga solo al abrir «Agregar con fotos». En el servidor, `npm run build`
lo copia a `dist/vendor/opencv.js` y se sirve desde tu dominio; en la vista previa de
Claude viene de jsDelivr.

1. Líneas rectas (Canny en Lab + Hough), puntuadas por qué tan «de borde» son, más líneas
   ajustadas con RANSAC a regiones de color uniforme (flood fill).
2. Cada par de verticales × par de horizontales forma un candidato; gana el que separa
   mejor «libro» de «fondo» (color adentro frente a afuera en los 4 lados), grande,
   con ángulos rectos y lados opuestos paralelos.
3. Ajuste fino de cada lado (±12 px) y consenso a 3 escalas (mediana de cada esquina).
4. Solo se aplica con confianza alta; si no, se usa la foto completa.

Probado con fotos reales tomadas a mano frente a una biblioteca: 1–1,5 s en un
computador; en un celular puede tardar unos segundos más (no bloquea la hoja).

### Lectura de las fotos: OpenRouter gratis o Claude

- **Vista previa (artifact de Claude):** lee Claude dentro de la página.
- **Servidor:** `POST /api/libros/analizar` usa, según el `.env`:
  - `OPENROUTER_API_KEY` → modelos **gratuitos** de visión de OpenRouter (idea tomada de
    [ceodaniyal/free-llm-image-to-text](https://github.com/ceodaniyal/free-llm-image-to-text)).
    Por defecto `amazon/nova-2-lite-v1:free` y, si no está disponible,
    `openrouter/free` (elige al azar un modelo gratuito que acepte imágenes). Límites de
    OpenRouter: 20 por minuto y 50 por día; 1000 por día si alguna vez compraste al menos
    10 USD en créditos. Las fotos van a un proveedor externo y algunos modelos gratuitos
    pueden registrar las entradas.
  - `ANTHROPIC_API_KEY` → Claude (de pago).
  - Con las dos claves (`IA_PROVEEDOR=auto`), se intenta OpenRouter y, si falla o llegas
    al límite, Claude. `IA_PROVEEDOR=openrouter` o `anthropic` fuerza uno.
  - `GET /api/libros/analizar/estado` dice qué proveedor está activo (la hoja lo muestra).

### Lector local de fotos (gratis, sin IA)

Servicio aparte en `lector/` (Python: zxing-cpp para el código de barras y RapidOCR para el
texto). Corre en el servidor junto a la app (`docker-compose.app.yml`, `LECTOR_URL`), sin
salir a internet y sin claves. Al tocar **«Leer datos de la foto»**:

1. Busca el **código de barras ISBN** en la contraportada (y en la portada), o el **ISBN impreso**
   («ISBN 978-…»), validado por su dígito de control.
2. Con el ISBN, la API completa título, autor, editorial y páginas desde el **catálogo abierto**
   (`api/catalogo.js`: Open Library y Google Books, con caché). Es exacto.
3. Sin ISBN, lee el texto de la portada (título y autor probables) y muestra hasta **5 libros del
   catálogo** que coinciden para que el usuario elija; al elegir, se completan sus datos.
4. Si no encuentra nada y hay IA configurada (OpenRouter o Claude), se intenta con IA.

En la pestaña **Estante** («Leer lomos») el lector gira la foto 90° en los dos sentidos y lee el texto
de cada lomo (autor y título); la posición de cada texto da la caja del lomo para recortarlo con sus
colores. Cada lomo se busca en el catálogo, y el título del catálogo **solo se usa si está escrito en
el lomo** (así «Los dragones del Edén» no se cambia por «The Dragons of Eden»); si no, queda el texto
leído para revisar. Con la foto real de 12 lomos leyó los 12 en ~2,5 s y ~400 MB de RAM.

Medido con fotos reales: el código de barras se lee en ~0,1 s; el texto en 0,5–2,5 s, con un pico
de ~410 MB de RAM (el contenedor tiene un tope de 600 MB y libera el lector de texto tras 10 min
sin uso). Limitación: el lector de texto no reconoce tildes ni la ñ y a veces pega palabras
(«AGUJEROSNEGROS»); por eso con texto el usuario confirma el libro del catálogo.

### Completar por ISBN (catálogo abierto)

Junto al campo ISBN hay un botón de búsqueda (o Enter en el campo). La API consulta
`GET /api/isbn/:isbn` → **Open Library** (gratis, sin clave) y, si falta algo, **Google Books**
(sin clave funciona con un límite bajo; con `GOOGLE_BOOKS_API_KEY` el límite es mayor).
Solo se llenan los campos vacíos: título, autor, páginas, editorial y descripción. La portada
del catálogo se usa cuando no hay foto propia; se baja en el servidor y se guarda en `/portadas`
como cualquier foto. Después de «Leer con IA», si se leyó un ISBN, la búsqueda se hace sola.
No necesita migraciones. Solo funciona con la API (no en el artifact de Claude).

## Colección: físico/virtual, lectura y nota

Cada libro tiene:
- **Formato:** `fisico` | `virtual`. En el lomo aparece un ícono de libro o de
  tableta, y los virtuales tienen el canto gris azulado en lugar de papel.
- **Lectura:** `pendiente` (círculo vacío) | `leyendo` (medio lleno, ámbar) |
  `leido` (verde con ✓).
- **Nota de resumen o referencia:** aparece en la contraportada como "Mi nota".
  Si está vacía, se muestra la descripción del libro.

Arriba están los conteos y la barra de avance de lectura. Se puede filtrar por
formato y por estado, y los filtros se combinan. Con un libro abierto, el panel de
abajo permite cambiar el formato, el estado y la nota. La nota se guarda sola unos
0,7 s después de dejar de escribir.

- Modo demo: los cambios se guardan en `localStorage` (solo ese navegador).
- Modo API: `PUT /api/libros/:id` parcial (ver `api/CAMBIOS-index.md`).

## Secuencia de la animación

`en estante` → `hover` (asoma 18 px) → `afuera` (sale recto del estante) →
`portada` (se desplaza al centro de la pantalla y gira 90°) → `interior` (la portada
se abre 180° sobre el lomo) → `contraportada` (cierra y gira 180°) → `afuera` →
`en estante`.

- Un solo libro abierto a la vez. Si tocas otro, el abierto revierte su animación
  completa mientras el nuevo sale.
- Las transiciones se pueden interrumpir en cualquier punto.
- Teclado: Tab para recorrer lomos, Enter/Espacio para avanzar, Esc para cerrar.
- Respeta `prefers-reduced-motion`.

## Fórmulas

- Alto = ancho de portada ÷ (ancho/alto de la imagen), limitado entre 0.5 y 1.1.
- Grosor = 0.85 · (ancho/200) · páginas^0.6, entre 8 px y 42 % del ancho.
  150 págs. ≈ 13 px · 300 ≈ 20 px · 600 ≈ 30 px (con portada de 150 px).
- Lomo: promedio del 8 % izquierdo de la portada; texto claro u oscuro según el
  mayor contraste WCAG. Prioridad: `color_lomo` manual → portada → hash del título.

## Correr

```bash
cd estanteria
npm install
npm run dev          # http://localhost:5173 (proxy /api → :3001)
npm run build        # dist/ para Nginx en /estanteria/
npm run build:demo   # dist-demo/index.html autocontenido
```

Con datos reales: `VITE_SOURCE=api npm run build` (lee `/api/libros` con el token
guardado en `localStorage.token`). Antes aplica las migraciones 002 a 006.

## Uso del componente

```jsx
import { Bookshelf } from './bookshelf';
<Bookshelf books={libros.map(fromLibro)} onSelectionChange={({ book, face }) => {}} />
```

## Siguiente fase (no incluida)

Orden manual por arrastre, una repisa por categoría, búsqueda por ISBN en
un catálogo abierto para completar páginas, y recorte manual de fotos.
