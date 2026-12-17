#!/usr/bin/env bash
# Prueba que una copia de la base SÍ se puede restaurar, sin tocar la base real.
#
#   scripts/probar-copia.sh                     (la copia más reciente)
#   scripts/probar-copia.sh <archivo.sql.gz>
#
# La carga en una base aparte (prueba_copia) dentro del mismo PostgreSQL, cuenta libros,
# usuarios y registros de actividad, y la borra al final. La base real no se toca.
# Variables: COMPOSE_DIR, SERVICIO_BD, CARPETA_COPIAS (las mismas de copia-base.sh).

set -euo pipefail

COMPOSE_DIR=${COMPOSE_DIR:-$PWD}
SERVICIO_BD=${SERVICIO_BD:-db}
CARPETA_COPIAS=${CARPETA_COPIAS:-$HOME/copias-mi-biblioteca}
PRUEBA=prueba_copia

aviso() { printf '%s  %s\n' "$(date '+%F %T')" "$*"; }
falla() { aviso "ERROR: $*" >&2; exit 1; }

if docker compose version >/dev/null 2>&1; then compose() { docker compose "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then compose() { docker-compose "$@"; }
else falla "no encuentro docker compose"; fi
cd "$COMPOSE_DIR" || falla "no existe la carpeta $COMPOSE_DIR"

copia=${1:-$(find "$CARPETA_COPIAS/diaria" -maxdepth 1 -name 'mi-biblioteca-*.sql.gz' -printf '%p\n' 2>/dev/null | sort | tail -n 1)}
[ -n "$copia" ] && [ -f "$copia" ] || falla "no encuentro ninguna copia en $CARPETA_COPIAS/diaria"
gzip -t "$copia" || falla "la copia está dañada: $copia"

# Corre un comando dentro del contenedor, con su propio usuario de PostgreSQL
en_bd() { compose exec -T "$SERVICIO_BD" sh -c "$1"; }

limpiar() { en_bd "dropdb -U \"\$POSTGRES_USER\" --if-exists $PRUEBA" >/dev/null 2>&1 || true; }
trap limpiar EXIT
limpiar
en_bd "createdb -U \"\$POSTGRES_USER\" $PRUEBA" || falla "no pude crear la base de prueba"

aviso "restaurando $(basename "$copia") en la base de prueba…"
gzip -dc "$copia" | en_bd "psql -q -X -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d $PRUEBA" >/dev/null \
  || falla "la copia NO se pudo restaurar"

contar() { # tabla → número de filas, o «—» si la tabla no existe en esa copia
  en_bd "psql -tA -X -U \"\$POSTGRES_USER\" -d $PRUEBA -c \"SELECT CASE WHEN to_regclass('$1') IS NULL THEN '—' ELSE (SELECT count(*)::text FROM $1) END\""
}
libros=$(contar libros); usuarios=$(contar usuarios); actividad=$(contar actividad)
[ "$libros" != "—" ] || falla "la copia no trae la tabla libros"

aviso "la copia se restaura bien: $libros libros, $usuarios usuarios, $actividad registros de actividad"
if [ -f "$CARPETA_COPIAS/ULTIMA_COPIA_OK" ]; then aviso "última copia correcta: $(cat "$CARPETA_COPIAS/ULTIMA_COPIA_OK")"; fi
