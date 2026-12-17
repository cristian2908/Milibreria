# Tarea: copias de seguridad diarias de Mi Biblioteca

Eres Claude Code en el servidor Linux de Jurado, dentro de una copia de este repositorio
(`~/Milibreria`). Habla con Jurado en español. La tarea deja programada una copia diaria de
la base de PostgreSQL y de las fotos, revisa que se pueda restaurar y explica cómo volver
atrás en una emergencia.

Los scripts ya están probados: `scripts/copia-base.sh` (la copia) y `scripts/probar-copia.sh`
(la restaura en una base aparte y la borra, sin tocar la real). Lee su encabezado antes de usarlos.

## Reglas

1. **Primero solo mirar** (parte A). No cambies nada hasta entregar lo que encontraste.
2. **Cada cambio, con un sí claro de Jurado**, sobre todo el `crontab` y cualquier cosa que
   toque la base real.
3. **Nunca muestres secretos ni el contenido de una copia:** las copias traen nombres, correos
   y hashes de contraseñas. Nada de `zcat` de una copia en pantalla; para revisarla basta lo que
   imprimen los scripts. Tampoco imprimas el `.env`.
4. Las copias van fuera del repositorio y fuera de lo que sirve Nginx (por defecto
   `~/copias-mi-biblioteca`, con permisos `700`/`600`).
5. Si algo falla, detente, muestra el error y explica la causa probable.

## Parte A · Mirar (solo lectura)

1. La carpeta del `docker-compose.yml` que corre PostgreSQL y el **nombre del servicio** de la
   base (`docker compose config --services`). La carpeta de fotos (`portadas/`).
2. Espacio: `df -h ~` y el tamaño de la base:
   `docker compose exec -T <db> sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT pg_size_pretty(pg_database_size(current_database()))"'`
   y `du -sh portadas`. Con 14 + 8 + 6 copias comprimidas debe sobrar espacio de lejos.
3. Que existan `flock` y `gzip` (y si hay `rsync`, mejor). Que el usuario pueda correr
   `docker compose` **sin sudo** (si necesita sudo, el cron irá en el de root, con rutas completas).
4. El `crontab -l` actual (solo para no duplicar nada).

## Parte B · Activar (cada paso con un sí)

5. `cd ~/Milibreria && git pull`.
6. **Primera copia a mano**, desde la carpeta del `docker-compose.yml`:
   `COMPOSE_DIR=$PWD SERVICIO_BD=<db> ~/Milibreria/scripts/copia-base.sh`
   Debe terminar en «listo: mi-biblioteca-….sql.gz (…, N tablas, M fotos)».
7. **Probar que se restaura:** `COMPOSE_DIR=$PWD SERVICIO_BD=<db> ~/Milibreria/scripts/probar-copia.sh`
   Debe decir «la copia se restaura bien: … libros, … usuarios …», con los mismos números que
   muestra la app. La base real no se toca.
8. **Programarla** con `crontab -e` (muestra las líneas a Jurado antes de guardarlas). Copia
   todos los días a las 3:15 y prueba de restauración los domingos a las 3:45:
   ```
   PATH=/usr/local/bin:/usr/bin:/bin
   15 3 * * * cd <carpeta del compose> && COMPOSE_DIR=<carpeta del compose> SERVICIO_BD=<db> <ruta>/Milibreria/scripts/copia-base.sh >> $HOME/copias-mi-biblioteca/copias.log 2>&1
   45 3 * * 0 cd <carpeta del compose> && COMPOSE_DIR=<carpeta del compose> SERVICIO_BD=<db> <ruta>/Milibreria/scripts/probar-copia.sh >> $HOME/copias-mi-biblioteca/copias.log 2>&1
   ```
   Al día siguiente, `tail -n 5 ~/copias-mi-biblioteca/copias.log` y
   `cat ~/copias-mi-biblioteca/ULTIMA_COPIA_OK` deben mostrar la copia de la madrugada.
9. **Una copia fuera del servidor (recomendado).** Una copia en el mismo disco no sirve si el
   disco se daña. Pregúntale a Jurado cuál prefiere:
   - un disco USB montado siempre en el servidor: agrega `COPIA_EXTRA=/ruta/del/disco/mi-biblioteca`
     a la línea diaria del cron (el script falla con un aviso si el disco no está montado);
   - o copiar de vez en cuando `~/copias-mi-biblioteca` a su computador
     (`scp -r usuario@servidor:copias-mi-biblioteca .`), sin subirla nunca a GitHub.

## Restaurar de verdad (solo en una emergencia, con un sí)

Solo si la base real se dañó o se borró algo importante. Antes, **siempre** prueba la copia
con `probar-copia.sh <archivo>` y saca una copia del estado actual con `copia-base.sh`.

1. `docker compose stop app-nueva` (y la app vieja si sigue corriendo).
2. Base nueva y vacía con el mismo nombre (el `$POSTGRES_*` es el del contenedor):
   `docker compose exec -T <db> sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'`
3. Cargar la copia:
   `gunzip -c ~/copias-mi-biblioteca/diaria/<copia>.sql.gz | docker compose exec -T <db> sh -c 'psql -q -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`
4. Si faltan fotos: `cp -an ~/copias-mi-biblioteca/fotos/. <carpeta del compose>/portadas/`.
5. `docker compose start app-nueva` y revisar desde el celular: entrar, ver libros, abrir uno.

## Informe final

En pocas líneas: dónde quedan las copias, cuánto ocupa una, las líneas del cron, el resultado de
la prueba de restauración y si hay copia fuera del servidor. Sin secretos ni datos de las copias.
