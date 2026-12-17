#!/usr/bin/env bash
# Copia de seguridad diaria de Mi Biblioteca: la base de PostgreSQL y las fotos.
#
#   scripts/copia-base.sh            (desde la carpeta del docker-compose.yml del servidor)
#
# Qué hace:
#   1. Saca la base con pg_dump DENTRO del contenedor de PostgreSQL (usa su propio usuario:
#      no hace falta escribir ninguna contraseña aquí) y la comprime.
#   2. Revisa que la copia esté completa antes de guardarla; si no, la descarta y falla.
#   3. Guarda 14 diarias, 8 semanales (domingos) y 6 mensuales (día 1); borra las más viejas.
#   4. Copia las fotos nuevas de portadas/ (nunca borra fotos de la copia).
#   5. Si COPIA_EXTRA apunta a otra carpeta (un disco USB, por ejemplo), copia todo allí también.
#
# Las copias traen datos personales y hashes de contraseñas: quedan con permisos 600,
# fuera del repositorio y fuera de lo que sirve Nginx.
#
# Variables (todas opcionales):
#   COMPOSE_DIR      carpeta del docker-compose.yml           (por defecto: la actual)
#   SERVICIO_BD      servicio de PostgreSQL en el compose      (db)
#   CARPETA_COPIAS   dónde guardar                              ($HOME/copias-mi-biblioteca)
#   CARPETA_FOTOS    fotos de los libros                        ($COMPOSE_DIR/portadas)
#   GUARDAR_DIARIAS / GUARDAR_SEMANALES / GUARDAR_MENSUALES     (14 / 8 / 6)
#   COPIA_EXTRA      segunda carpeta para tener otra copia      (vacío: no se usa)

set -euo pipefail
umask 077

COMPOSE_DIR=${COMPOSE_DIR:-$PWD}
SERVICIO_BD=${SERVICIO_BD:-db}
CARPETA_COPIAS=${CARPETA_COPIAS:-$HOME/copias-mi-biblioteca}
CARPETA_FOTOS=${CARPETA_FOTOS:-$COMPOSE_DIR/portadas}
GUARDAR_DIARIAS=${GUARDAR_DIARIAS:-14}
GUARDAR_SEMANALES=${GUARDAR_SEMANALES:-8}
GUARDAR_MENSUALES=${GUARDAR_MENSUALES:-6}
COPIA_EXTRA=${COPIA_EXTRA:-}

aviso() { printf '%s  %s\n' "$(date '+%F %T')" "$*"; }
falla() { aviso "ERROR: $*" >&2; exit 1; }

# docker compose (v2) o docker-compose (v1)
if docker compose version >/dev/null 2>&1; then compose() { docker compose "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then compose() { docker-compose "$@"; }
else falla "no encuentro docker compose"; fi

cd "$COMPOSE_DIR" || falla "no existe la carpeta $COMPOSE_DIR"
mkdir -p "$CARPETA_COPIAS"/{diaria,semanal,mensual,fotos}
chmod 700 "$CARPETA_COPIAS"

# Una sola copia a la vez (por si cron la lanza mientras otra sigue corriendo)
exec 9>"$CARPETA_COPIAS/.bloqueo"
flock -n 9 || falla "ya hay otra copia en curso"

sello=$(date +%F_%H%M)
nombre="mi-biblioteca-$sello.sql.gz"
parcial="$CARPETA_COPIAS/diaria/.$nombre.parcial"
trap 'rm -f "$parcial"' EXIT

# 1. Base de datos. Las variables $POSTGRES_* son las del contenedor (comillas simples a propósito).
aviso "copiando la base (servicio $SERVICIO_BD)…"
# shellcheck disable=SC2016  # las comillas simples son a propósito: se expanden dentro del contenedor
compose exec -T "$SERVICIO_BD" sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges' \
  | gzip -9 > "$parcial" || falla "pg_dump no terminó bien"

# 2. Revisión: gzip sano y el final que pg_dump escribe solo cuando termina completo
gzip -t "$parcial" || falla "la copia salió dañada"
grep -q 'PostgreSQL database dump complete' <<<"$(gzip -dc "$parcial" | tail -n 5)" \
  || falla "la copia quedó incompleta"
tablas=$(gzip -dc "$parcial" | grep -c '^CREATE TABLE' || true)
[ "$tablas" -gt 0 ] || falla "la copia no trae ninguna tabla"
mv "$parcial" "$CARPETA_COPIAS/diaria/$nombre"
chmod 600 "$CARPETA_COPIAS/diaria/$nombre"
trap - EXIT

# 3. Semanal (domingo) y mensual (día 1): enlaces a la misma copia, sin ocupar más disco
[ "$(date +%u)" = 7 ] && ln -f "$CARPETA_COPIAS/diaria/$nombre" "$CARPETA_COPIAS/semanal/$nombre"
[ "$(date +%d)" = 01 ] && ln -f "$CARPETA_COPIAS/diaria/$nombre" "$CARPETA_COPIAS/mensual/$nombre"

rotar() { # carpeta, cuántas guardar
  local viejas
  viejas=$(find "$1" -maxdepth 1 -name 'mi-biblioteca-*.sql.gz' -printf '%f\n' | sort -r | tail -n +"$(($2 + 1))")
  for f in $viejas; do rm -f -- "$1/$f"; done
}
rotar "$CARPETA_COPIAS/diaria" "$GUARDAR_DIARIAS"
rotar "$CARPETA_COPIAS/semanal" "$GUARDAR_SEMANALES"
rotar "$CARPETA_COPIAS/mensual" "$GUARDAR_MENSUALES"

# 4. Fotos: solo agrega las nuevas; una foto borrada en la app sigue en la copia
fotos="sin carpeta de fotos"
if [ -d "$CARPETA_FOTOS" ]; then
  if command -v rsync >/dev/null 2>&1; then rsync -a "$CARPETA_FOTOS"/ "$CARPETA_COPIAS/fotos"/
  elif grep -q 'update\[=' <<<"$(cp --help 2>&1)"; then cp -a --update=none "$CARPETA_FOTOS"/. "$CARPETA_COPIAS/fotos"/
  else cp -a -n "$CARPETA_FOTOS"/. "$CARPETA_COPIAS/fotos"/; fi
  chmod -R go-rwx "$CARPETA_COPIAS/fotos"
  fotos="$(find "$CARPETA_COPIAS/fotos" -type f | wc -l) fotos"
fi

# 5. Segunda copia en otro disco
if [ -n "$COPIA_EXTRA" ]; then
  [ -d "$COPIA_EXTRA" ] || falla "COPIA_EXTRA no existe o no está montada: $COPIA_EXTRA"
  if command -v rsync >/dev/null 2>&1; then rsync -a --delete "$CARPETA_COPIAS"/{diaria,semanal,mensual} "$COPIA_EXTRA"/ && rsync -a "$CARPETA_COPIAS/fotos" "$COPIA_EXTRA"/
  else cp -a "$CARPETA_COPIAS"/{diaria,semanal,mensual,fotos} "$COPIA_EXTRA"/; fi
fi

date '+%F %T' > "$CARPETA_COPIAS/ULTIMA_COPIA_OK"
aviso "listo: $nombre ($(du -h "$CARPETA_COPIAS/diaria/$nombre" | cut -f1), $tablas tablas, $fotos)"
