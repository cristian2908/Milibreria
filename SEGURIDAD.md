# Tarea: revisar y reforzar la seguridad de Mi Biblioteca en el servidor

Eres Claude Code en el servidor Linux de Jurado, dentro de una copia de este repositorio.
Habla con Jurado en español. Esta tarea revisa los 20 puntos de seguridad que dependen del
servidor (el código de `api/index.js`, el inicio de sesión, Nginx, `.env`, Docker y HTTPS),
que no están en el repositorio. Lo que sí está en el repositorio ya se corrigió y se probó
(ver «Ya resuelto en el repositorio» al final).

Haz primero `DESPLIEGUE.md` si todavía no se hizo: esta tarea supone que la estantería y
`api/estanteria-routes.js` ya están montadas.

**Si ya se cambió a la app nueva (`MIGRAR.md`),** su código ya cubre los puntos 6, 7, 8, 9, 10,
11, 12, 13, 14, 17 y 18 (con pruebas en `api/test/`): contraseñas con bcrypt, login con límite de
intentos fallidos, todas las rutas con sesión, cada quien solo sus libros, roles leídos de la base
en cada pedido, encabezados y CSP puestos por la app. En ese caso revisa sobre todo 1, 3, 5, 16, 19
y 20.

## Reglas

1. **Primero solo mirar.** La parte A no cambia nada: lee, busca y arma el informe.
2. **Cada cambio, con un sí.** Antes de tocar `api/index.js`, el frontend, Nginx,
   `docker-compose.yml` o `.env`, muestra el cambio exacto y espera un sí claro de Jurado.
   Haz una copia del archivo antes (`cp archivo archivo.bak-$(date +%F)`).
3. **Nunca muestres secretos.** No imprimas el contenido de `.env`, claves, contraseñas,
   `JWT_SECRET`, `POSTGRES_PASSWORD`, tokens ni hashes de contraseñas. Para revisar un valor
   usa comandos que solo digan su largo o si existe, por ejemplo:
   `awk -F= '/^JWT_SECRET=/{print length($2)}' .env`.
4. **Nginx:** después de cada cambio, `nginx -t` dentro del contenedor y solo entonces
   `nginx -s reload`. Si `nginx -t` falla, vuelve a la copia.
5. Si algo falla, detente, muestra el error y explica la causa probable. No reintentes a ciegas.
6. Si encuentras contraseñas guardadas sin hash o una clave expuesta, **detente y avisa**
   antes de seguir: eso se arregla con un plan aparte (rotar la clave o migrar los hashes).

## Parte A · Revisión (solo lectura)

Ubica la instalación como en `DESPLIEGUE.md` (paso 1). Revisa cada punto y anota
**Bien / Falla / No aplica** con una línea de evidencia (archivo y línea, o comando).

1. **Ocultar API keys.** `.env` con permisos `600` y fuera de lo que sirve Nginx: `curl -s -o /dev/null -w '%{http_code}' http://localhost/.env` debe dar 404. Ninguna clave en el frontend: `grep -rIl -E 'sk-or-|sk-ant-' <carpeta del frontend>` vacío. `docker-compose.yml` sin claves escritas (debe usar `env_file` o `${VAR}`).

2. **Secretos fuera de Git.** Si la carpeta del servidor es un repositorio Git: `git log -p --all | grep -c -E 'sk-or-v1-|sk-ant-|JWT_SECRET=.|POSTGRES_PASSWORD=.'` debe dar 0, y `.env` debe estar en `.gitignore`. Si aparece algo, la solución es **rotar** esa clave (crear una nueva y anular la vieja), no solo borrar el historial.

3. **Key pública para la DB.** No aplica: el navegador nunca habla con PostgreSQL, solo con la API. Verifica que el puerto 5432 no esté publicado: en `docker-compose.yml` el servicio de la base no debe tener `ports:` (o solo `127.0.0.1:5432:5432`), y `ss -tlnp | grep 5432` no debe mostrar `0.0.0.0`.

4. **Row-Level Security.** Lista cada consulta a `libros` en `api/index.js` (`grep -n -E "FROM libros|UPDATE libros|DELETE FROM libros" api/index.js`). Cada una debe filtrar por `usuario_id = $n` con el id del token, salvo las de admin a propósito. RLS de PostgreSQL no hace falta si esto se cumple (con un solo usuario de base, el dueño de la tabla se salta RLS).

5. **Encriptar datos sensibles.** Contraseñas con hash (punto 10). `JWT_SECRET` de 32 caracteres o más (solo el largo). Copias de seguridad (`backups/`, `*.sql.gz`) con permisos `600`.

6. **Forzar la autenticación.** Lista todas las rutas (`grep -n -E "app\.(get|post|put|delete|patch)\(" api/index.js`). Todas, salvo login, registro (si existe) y salud, deben pasar por el middleware del token. Revisa que `jwt.verify` fije el algoritmo (`{ algorithms: ['HS256'] }`) y que `jwt.sign` tenga `expiresIn`.

7. **Restringir el acceso a registros.** `GET`, `PUT` y `DELETE /api/libros/:id` deben incluir `AND usuario_id = $n` (o ser solo para admin). Prueba con un token de lector que no pueda borrar libros ajenos.

8. **Bloquear manipulación de campos.** Ninguna ruta debe copiar `req.body` entero a la base. En especial: crear o editar usuario **no** puede aceptar `rol` ni `id` del cuerpo, salvo que lo haga un admin.

9. **Proteger session cookies.** La app usa un token Bearer guardado en `localStorage`, no cookies. Si hay cookies, deben tener `HttpOnly; Secure; SameSite=Lax`. Revisa el `expiresIn` del token (recomendado: 7 días o menos).

10. **Hashear contraseñas.** El registro y el cambio de contraseña usan `bcrypt` (costo 10 o más) o `argon2`. En la base, la columna de contraseña debe empezar por `$2a$`, `$2b$` o `$argon2`: `SELECT count(*) FILTER (WHERE password !~ '^\$(2[aby]|argon2)') FROM usuarios;` (ajusta el nombre de la columna) debe dar 0. No muestres ningún hash.

11. **Rate limiting.** Login sin límite de intentos = falla. (Las rutas de fotos y de lectura con IA ya tienen límite en `estanteria-routes.js`.)

12. **Protección contra bots.** ¿Hay registro público? Si la biblioteca es personal, lo más seguro es cerrarlo y crear usuarios solo como admin. Revisa también que el login responda igual con usuario inexistente que con contraseña mala.

13. **Parametrizar queries.** `` grep -n -E 'query\(\s*`[^`]*\$\{' api/index.js ``: ninguna consulta debe meter `req.body`, `req.params` o `req.query` dentro del texto SQL. Los nombres de columna solo pueden venir de una lista fija.

14. **Validar inputs.** Las rutas propias de la app (usuarios, recomendaciones, etc.) deben validar tipo y largo: textos con `.slice()`, números con rango, listas cerradas para estados y roles.

15. **Sanitizar contenido.** En el frontend principal, `grep -rn -E "innerHTML|insertAdjacentHTML|document.write" <frontend>`: si se usan con datos de la base (títulos, autores, notas), es una falla de XSS. Arreglo: `textContent` o una función `escapar()`.

16. **Restringir archivos.** Que `/portadas/` sirva solo imágenes, con los encabezados de la parte B, y que `client_max_body_size 12m` esté solo en las rutas de fotos (en el resto, 1m).

17. **Devolver datos necesarios.** Ninguna respuesta debe incluir la contraseña (aunque sea el hash): revisa login, `/api/usuarios` y perfil. `SELECT *` sobre usuarios es una falla. Los errores 500 no deben devolver `e.message` ni el stack.

18. **Security headers.** `curl -sI http://localhost/` y `curl -sI http://localhost/estanteria/`: compara con los de la parte B.

19. **Forzar HTTPS.** ¿Responde por `https://<dominio>.duckdns.org`? ¿`http://` redirige a `https://`?

20. **Escanear dependencias.** `npm audit --omit=dev` en la carpeta de la API. `docker compose images` para ver versiones de `node`, `postgres` y `nginx`.

Entrega el informe como tabla (punto · estado · evidencia · arreglo propuesto) antes de la parte B.

## Parte B · Arreglos (cada uno con un sí)

Propón solo los que salieron **Falla** en la parte A, en este orden de prioridad:
10, 6, 7, 8, 13, 15, 17, 1, 11/12, 18, 16, 19, 5, 9, 14, 20.

### Encabezados de seguridad (18) y archivos (16)

En el `server` de Nginx (todo el sitio):

```nginx
server_tokens off;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Permissions-Policy "camera=(self), microphone=(), geolocation=()" always;
client_max_body_size 1m;   # si el frontend principal sube archivos por otra ruta, súbele el límite solo a esa
```

En `location /estanteria/` (además de lo que ya tiene). Nginx no hereda los `add_header`
del `server` si el `location` tiene los suyos, por eso se repiten:

```nginx
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(self), microphone=(), geolocation=()" always;
add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'sha256-04oShbyR/O4zIZ6mHuEEaQUte3zMYpEjPJOOEz2lfVI=' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'" always;
```

- Esta política se probó en Chromium con la estantería compilada: carga, abre «Agregar» y el
  recorte con OpenCV funciona sin violaciones.
- `'unsafe-eval'` es obligatorio solo aquí: OpenCV.js crea funciones con `new Function`.
  Por eso la política va en `/estanteria/` y no en todo el sitio.
- El `sha256-…` es el del pequeño script de tema de `estanteria/index.html`. Si ese script
  cambia, recalcúlalo después de `npm run build`:
  `node -e "const h=require('fs').readFileSync('estanteria/dist/index.html','utf8').match(/<script>([\s\S]*?)<\/script>/)[1];console.log('sha256-'+require('crypto').createHash('sha256').update(h).digest('base64'))"`
- No apliques esta CSP al frontend principal sin revisarlo: si usa `<script>` en línea u
  `onclick=""`, se rompería.

En `location /portadas/`:

```nginx
add_header X-Content-Type-Options "nosniff" always;
add_header Content-Security-Policy "default-src 'none'; img-src 'self'; sandbox" always;
add_header Cache-Control "public, max-age=2592000" always;
```

En las rutas de fotos de la API, el límite grande:

```nginx
location ~ ^/api/(portadas|libros/analizar)$ {
  client_max_body_size 12m;
  # mismo proxy_pass y encabezados que tu location /api/
}
```

### Límite de intentos en el login (11 y 12)

Sin dependencias nuevas, en Nginx. En el bloque `http` (o al inicio del archivo de
configuración incluido):

```nginx
limit_req_zone $binary_remote_addr zone=login:10m rate=5r/m;
```

y en el `server`, con la ruta real del login:

```nginx
location = /api/login {
  limit_req zone=login burst=5 nodelay;
  limit_req_status 429;
  # mismo proxy_pass y encabezados que tu location /api/
}
```

Para que la API vea la IP real detrás de Nginx: `app.set('trust proxy', 1)` en `api/index.js`.

### HTTPS (19)

Es el cambio más grande: plantéalo como plan antes de tocar nada.
- Lo usual con DuckDNS: `certbot` con el desafío DNS de DuckDNS (no necesita abrir el puerto 80)
  o con el desafío HTTP si el router reenvía el 80 al servidor.
- Monta los certificados en el contenedor de Nginx, agrega `listen 443 ssl;` y un `server`
  en el 80 que haga `return 301 https://$host$request_uri;`.
- Solo cuando HTTPS funcione bien unos días, agrega
  `add_header Strict-Transport-Security "max-age=31536000" always;`.
- Programa la renovación automática (`certbot renew`) y verifica con `certbot renew --dry-run`.

### Contraseñas (10)

Si alguna contraseña está sin hash: no la conviertas a ciegas. Propón que en el próximo login
correcto se guarde con `bcrypt.hash(password, 12)`, o que Jurado las restablezca.

## Ya resuelto en el repositorio (no lo repitas)

`api/estanteria-routes.js` y la estantería, con pruebas automáticas:
- **1:** los errores ya no nombran variables de entorno ni repiten el mensaje del proveedor de IA.
- **6 y 7:** las 4 rutas exigen token; el rol `lector` recibe 403; el `usuario_id` sale del token.
- **8 y 14:** `POST /api/libros` solo guarda columnas de una lista fija, con tipo y largo
  validados. Ignora `usuario_id`, `id` y `leido_en` del cuerpo, y descarta objetos, colores
  y URLs raras.
- **11:** 8 lecturas con IA por minuto y 60 por día por usuario, 40 fotos por hora y 60 libros
  cada 10 minutos (responde 429 con `Retry-After`). El token se verifica **antes** de leer
  el cuerpo, así nadie sin sesión puede mandar 12 MB.
- **13:** todas las consultas llevan parámetros (`$1, $2…`).
- **15 y 16:** las fotos se aceptan solo si su firma real es JPEG, PNG o WebP (no basta con
  lo que diga el archivo). La estantería solo usa en `url("…")` rutas de `/portadas/` o
  `https` sin comillas ni paréntesis.
- **17:** crear un libro ya no devuelve `usuario_id`.
- **20:** `npm audit` de la estantería en 0 (Vite pasó a 6.4.6).
- **2:** el historial del repositorio de GitHub se revisó: sin claves ni `.env`.

## Cuentas, maestro y actividad (revisión del código, ya en el repositorio)

Revisado contra los puntos de OWASP para cuentas y sesiones y la Ley 1581 de 2012. Cada fila
tiene pruebas en `api/test/api.test.js` («cuentas: registro con aprobación…»).

| Riesgo | Cómo queda cubierto |
|---|---|
| Contraseñas robadas de la base | bcrypt costo 12; nunca salen en respuestas, exportaciones ni en el registro de actividad. |
| Contraseñas fáciles | mínimo 10 caracteres, lista de contraseñas comunes, no puede contener el usuario ni el correo. |
| Cuentas falsas o automáticas | el registro viene **cerrado**; abierto, cada cuenta queda «pendiente» hasta que el admin la aprueba; campo trampa para robots; 5 solicitudes por hora por IP; máximo 30 pendientes. |
| Averiguar qué correos o cuentas existen | registro, reenvío y «olvidé mi contraseña» responden igual exista o no el correo; si el correo ya tiene cuenta, al dueño le llega un aviso. |
| Adivinar el código del correo | 6 números al azar (`crypto.randomInt`), se guarda solo su huella HMAC, vence en 15 minutos, 5 intentos, comparación en tiempo constante, 1 código por minuto y 5 por hora. |
| Sesión que sigue viva tras un cambio | cambiar o restablecer la contraseña, el cambio de clave por el admin o un bloqueo cierran las sesiones anteriores (`sesiones_desde`). Una cuenta bloqueada o pendiente no pasa con un token viejo. |
| Quedarse sin admin | no se puede bloquear, bajar de rol ni borrar al último admin activo, ni bloquearse a sí mismo. |
| Ver o cambiar libros ajenos | solo el admin entra al maestro; el rol se lee de la base en cada pedido. Las búsquedas van con parámetros y los comodines escapados. |
| Fórmulas peligrosas al abrir el CSV en Excel | toda celda que empiece por `=`, `+`, `-`, `@` sale con un apóstrofo delante. |
| Exportaciones masivas | solo admin, 20 por hora, y cada una queda en el registro. El JSON no trae hashes. |
| Correo enviado sin cifrar | `requireTLS` en el puerto 587 (o TLS directo en 465). La clave SMTP solo vive en `.env`. Los correos son texto plano, sin enlaces. |
| Registro de actividad que guarde de más | solo acción, usuario, objeto, IP y navegador; el detalle solo acepta valores simples y cortos (lo arma el servidor, nunca el navegador); nunca contraseñas ni códigos. Se borra solo a los `ACTIVIDAD_DIAS` (365). |
| Datos personales (Ley 1581) | casilla de autorización obligatoria con su finalidad; se guarda la fecha en que se aceptó; el admin puede corregir o borrar los datos de cualquier persona. |

**Queda en manos de Jurado:**
- **HTTPS (punto 19) antes de abrir el registro.** Sin él, contraseñas y códigos viajan sin
  cifrar. La app lo avisa en Usuarios.
- La clave SMTP: la escribe Jurado con `read -rs` (MIGRAR.md, parte D), nunca en un chat.
- Poner el repositorio de GitHub en **privado**.
- Escribir una política corta de tratamiento de datos (quién responde, para qué se usan, cómo
  pedir corrección o borrado) antes de dar cuentas a personas fuera de la familia.
- Guardar las exportaciones (CSV/JSON) en un lugar seguro: traen nombres y correos.
- Activar las copias de seguridad diarias (`COPIAS.md`) y tener una copia fuera del servidor.

## Informe final

En pocas líneas: la tabla de la parte A con el estado final, qué se cambió (archivo y
copia de respaldo), qué quedó pendiente y por qué. Sin secretos.
