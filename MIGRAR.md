# Tarea: poner la app nueva (con inicio de sesión) al lado de la vieja y luego cambiarla

Eres Claude Code en el servidor Linux de Jurado, dentro de una copia de este repositorio
(`~/Milibreria`). Habla con Jurado en español.

La app nueva junta en un solo servicio la API, el inicio de sesión y el frontend (la estantería
3D). Usa **la misma base de datos** y **los mismos usuarios** que la app vieja: cada quien entra
con su usuario y contraseña de siempre. El plan es probarla al lado de la vieja, sin tocar nada
de lo que hoy funciona, y solo después hacer el cambio.

## Reglas

1. **Primero solo mirar** (parte A). No cambies nada hasta entregar el inventario.
2. **Cada cambio, con un sí claro de Jurado.** Antes de tocar `.env`, `docker-compose.yml` o
   Nginx, haz una copia (`cp archivo archivo.bak-$(date +%F)`) y muestra el cambio exacto.
3. **Nunca muestres secretos:** ni el contenido de `.env`, ni contraseñas, ni `JWT_SECRET`,
   ni hashes. Para revisar un valor, solo su largo o su prefijo de 4 caracteres.
4. La app vieja sigue funcionando hasta el paso 11. No la detengas ni la borres sin un sí.
5. Si algo falla, detente, muestra el error y explica la causa probable.

## Parte A · Inventario (solo lectura)

1. **Ubica la instalación:** `docker-compose.yml`, los servicios (API, PostgreSQL, Nginx), la
   carpeta del código de la API vieja y la carpeta de portadas.
2. **Qué hace la app vieja.** Lista sus rutas
   (`grep -n -E "app\.(get|post|put|patch|delete)\(" <api vieja>/index.js`) y sus pantallas
   (archivos del frontend). La app nueva tiene: iniciar sesión, cambiar contraseña,
   administrar usuarios (admin), la estantería 3D con filtros y búsqueda, agregar libros a mano
   o con fotos y lectura con IA, notas, categorías y estado de lectura. **Haz una lista de lo
   que la vieja tiene y la nueva no** (por ejemplo, recomendaciones, prioridades o reportes).
   Jurado debe verla antes de seguir: lo que falte se agrega primero en el repositorio.
3. **La tabla de usuarios.** Con `\d <tabla>` en `psql`, anota:
   - el nombre de la tabla y de las columnas de id, login (usuario o correo), contraseña, rol
     y nombre;
   - los valores de rol: `SELECT <col_rol>, count(*) FROM <tabla> GROUP BY 1;`;
   - el formato de las contraseñas, **solo el prefijo**:
     `SELECT left(<col_clave>, 4) AS prefijo, count(*) FROM <tabla> GROUP BY 1;`.
     Deben empezar por `$2a$`, `$2b$` o `$2y$` (bcrypt). Si alguna no, **detente y avisa**:
     esas cuentas no podrán entrar y hay que darles una contraseña nueva.
4. **La tabla `libros`:** `\d libros`. Debe tener `usuario_id`. Las columnas que falten las
   agrega la app al arrancar (solo agrega, nunca borra ni cambia las que existen).

Entrega el inventario y los valores que propones para el `.env`:

```
USUARIOS_TABLA=…   USUARIOS_ID=…   USUARIOS_LOGIN=…   USUARIOS_HASH=…
USUARIOS_ROL=…     USUARIOS_NOMBRE=…
ROL_ADMIN=…        ROL_EDITOR=…    ROL_LECTOR=…
```

## Parte B · Probar la app nueva al lado (cada paso con un sí)

5. **Copia de seguridad de la base:**
   `docker compose exec -T <db> pg_dump -U <usuario> <base> | gzip > backups/antes-app-nueva-$(date +%F).sql.gz && chmod 600 backups/*.sql.gz`
6. **Código al día:** `cd ~/Milibreria && git pull`.
7. **`.env`:** agrega las líneas `USUARIOS_*` y `ROL_*` de la parte A (no son secretos).
   `JWT_SECRET`: revisa solo su largo
   (`awk -F= '/^JWT_SECRET=/{print length($2)}' .env`). Si tiene menos de 32 caracteres, la app
   nueva no arranca: pídele a Jurado que genere uno nuevo con `openssl rand -base64 48` y que
   **él** lo escriba en el `.env` (las sesiones abiertas se cierran; nada más cambia).
   **Clave de OpenRouter** (para «Leer con IA»): comprueba si existe, sin mostrarla:
   `grep -q '^OPENROUTER_API_KEY=.' .env && echo true || echo false`. Si no existe, pídele a
   Jurado que cree una clave gratis en https://openrouter.ai/keys y que corra **él mismo**, en la
   carpeta del `docker-compose.yml` (en Claude Code, con `!` delante; la clave no se ve):

   ```bash
   read -rs -p "Clave de OpenRouter: " K && printf '\nOPENROUTER_API_KEY=%s\nIA_PROVEEDOR=auto\n' "$K" >> .env && unset K
   ```

   Sin clave la app funciona igual: las fotos y los lomos se leen con el lector local (paso 8).
   La clave es opcional (respaldo cuando el lector no encuentra nada).
8. **Servicio nuevo en `docker-compose.yml`:** copia los bloques `app-nueva` y `lector` de
   `docker-compose.app.yml` (el lector lee el código de barras ISBN y el texto impreso de las
   fotos, gratis y sin IA; ocupa hasta 600 MB de RAM solo mientras lee texto), con:
   - `build: ./lector` apuntando a la carpeta `lector/` del repositorio;
   - `build:` apuntando a `~/Milibreria` (ruta absoluta o relativa al compose);
   - `DB_HOST:` con el nombre real del servicio de PostgreSQL;
   - el volumen de portadas apuntando a la misma carpeta que ya sirve Nginx. El contenedor corre
     como el usuario `node` (uid 1000): si esa carpeta no permite escribir a ese uid, propón
     `sudo chown -R 1000:1000 <carpeta>` o un grupo compartido, y espera el sí.
   Antes de agregar el lector, revisa la RAM libre con `free -m`: si quedan menos de 700 MB
   disponibles con todo corriendo, díselo a Jurado y deja el lector para después (la app
   funciona sin él; solo cambia cómo se leen las fotos).
   Explícale a Jurado antes que, al arrancar, la app corre las migraciones `001` a `007` sobre la
   base compartida: solo **agregan** columnas e índices si faltan (`IF NOT EXISTS`). La app vieja
   sigue funcionando igual.
9. **Arrancar:** `docker compose up -d --build lector app-nueva` y luego
   `docker compose logs --tail 30 app-nueva`. El lector se revisa con
   `docker compose exec lector python -c "import urllib.request;print(urllib.request.urlopen('http://localhost:8088/salud').read())"`. Debe decir «Base lista» y «escuchando en el
   puerto 3000». Si dice que falta `JWT_SECRET` o que no existe la tabla de usuarios, vuelve
   al paso 7.
10. **Probar:**
    - `curl -s http://localhost:8081/api/salud` → `{"ok":true}`.
    - Jurado abre `http://<IP-del-servidor-en-la-casa>:8081` en el celular (en la misma red
      Wi-Fi), entra con su usuario y contraseña de siempre y revisa que estén sus libros.
    - En «Menú → Usuarios» (solo admin) revisa que estén todas las cuentas con su rol.
    - **Lector:** Agregar → Con fotos → foto de la contraportada con el código de barras →
      «Leer datos de la foto». Debe llenar título, autor y páginas desde Open Library. Luego
      Agregar → Estante → foto de un estante → «Leer lomos». Si dice que no se pudo leer, mira
      `docker compose logs --tail 30 lector app-nueva`.
    - La app vieja sigue respondiendo como antes.
    - Si nadie tiene rol admin, crea uno sin que la contraseña quede en pantalla:
      `docker compose exec app-nueva node crear-usuario.js` (la escribe Jurado).

## Parte C · Cambiar (con un sí)

11. **Nginx:** haz que `location /` y `location /api/` vayan a `app-nueva:3000`, con los mismos
    `proxy_set_header` que ya usa la API vieja (incluido `X-Forwarded-For` y
    `X-Forwarded-Proto`). `location /portadas/` puede quedarse en Nginx. Agrega:
    - un `location ~ ^/api/(portadas|libros/analizar)$` con `client_max_body_size 12m;`
      (el resto con 1m);
    - el límite de intentos del login de `SEGURIDAD.md` (zona `login`) apuntando a
      `location = /api/login`.
    Los encabezados de seguridad y la CSP ya los pone la app nueva: no los dupliques en Nginx
    para `/` y `/api/`. `nginx -t` y solo entonces `nginx -s reload`.
12. **Verificar** desde el celular con la dirección de siempre (`<dominio>.duckdns.org`): entrar,
    ver libros, agregar uno con fotos y «Leer con IA», cerrar sesión.
13. **La app vieja:** déjala detenida pero sin borrar una semana, por si hay que volver:
    `docker compose stop <api vieja>` (con un sí). Quita el puerto `8081` de `app-nueva`.
14. **Después:** sigue `SEGURIDAD.md`. Con la app nueva ya quedan cubiertos en el código los
    puntos 6, 7, 8, 9, 10, 11, 12, 13, 14, 17 y 18; revisa sobre todo 1, 3, 5, 16, 19 y 20.

## Parte D · Cuentas nuevas, correo, maestro y actividad (cada paso con un sí)

Esto llega con la versión que agrega: pedir cuenta desde la pantalla de entrada (con tu
aprobación), verificar el correo, recuperar la contraseña, bloquear cuentas, el maestro de
libros con exportación y el registro de actividad. Hazlo cuando la app nueva ya esté funcionando.

15. **Copia de la base** (como en el paso 5, con otro nombre:
    `backups/antes-cuentas-$(date +%F).sql.gz`) y `git pull`.
16. **Reconstruir y arrancar:** `docker compose -f docker-compose.app.yml up -d --build app-nueva`.
    Al arrancar, la app crea solas las tablas nuevas (`cuentas`, `codigos_correo`, `actividad`,
    `ajustes`); no cambia ni borra nada de lo que existe. En el log debe decir
    «Base lista (8 migraciones revisadas)». Las cuentas que ya existían siguen activas.
17. **Correo (opcional, recomendado).** Con Gmail: Jurado activa la verificación en 2 pasos y
    crea una «contraseña de aplicación» en su cuenta de Google. Luego, con un sí:
    - agrega al `.env` las líneas `SMTP_HOST`, `SMTP_PORT`, `SMTP_USUARIO` y `CORREO_DE` de
      `.env.example` (no son secretas);
    - la clave la escribe **Jurado**, sin que se vea en pantalla ni quede en el historial
      (la contraseña de aplicación de Google va sin espacios):
      `read -rs SMTP_CLAVE && printf 'SMTP_CLAVE=%s\n' "$SMTP_CLAVE" >> .env && unset SMTP_CLAVE`
    - revisa solo que exista: `awk -F= '/^SMTP_CLAVE=/{print length($2)}' .env` (16 con Gmail);
    - reinicia `app-nueva`. En la app, **Usuarios** debe decir «Envío de correos: activo».
18. **Nginx:** agrega a la zona `login` de `SEGURIDAD.md` también `location = /api/registro` y
    `location ~ ^/api/(registro/(verificar|reenviar)|clave/(olvido|restablecer))$` (además del
    límite que ya trae la app). `nginx -t` y solo entonces `nginx -s reload`.
19. **HTTPS antes de abrir el registro.** Sin HTTPS, las contraseñas viajan sin cifrar; la app
    lo avisa en Usuarios. Si todavía no hay HTTPS, deja el registro cerrado (así viene) y crea
    las cuentas tú mismo desde Usuarios.
20. **Probar** desde el celular: abre el registro en Usuarios, pide una cuenta de prueba con otro
    correo, verifica el código, apruébala, entra con ella, prueba «¿Olvidaste tu contraseña?»,
    descarga el CSV del maestro y mira la Actividad. Al final borra la cuenta de prueba.

## Cómo volver atrás

Restaura la copia del Nginx (`.bak-…`), `nginx -t`, recarga, y `docker compose start <api vieja>`.
La base no necesita volver atrás: la app nueva solo agregó columnas y tablas nuevas. Si hiciera falta, la copia
del paso 5 se restaura con
`gunzip -c backups/antes-app-nueva-….sql.gz | docker compose exec -T <db> psql -U <usuario> -d <base>`.

## Informe final

En pocas líneas: el inventario (y lo que la app nueva no tiene), qué se cambió con sus copias,
el resultado de cada prueba y cómo volver atrás. Sin secretos.
