#!/bin/sh
# Entrada de la imagen de Open Factura. Escribe la configuración del entorno en
# server/.dev.vars (wrangler dev sólo pasa a la Worker lo que hay ahí), aplica las
# migraciones de D1 y arranca el Worker. Los secretos nunca se imprimen.
set -eu

: "${APP_URL:?APP_URL es obligatorio}"
: "${BETTER_AUTH_SECRET:?BETTER_AUTH_SECRET es obligatorio}"
: "${CRED_KEK_V1:?CRED_KEK_V1 es obligatorio}"
: "${ADMIN_TOKEN:?ADMIN_TOKEN es obligatorio}"

WRANGLER="node /app/node_modules/wrangler/bin/wrangler.js"
ESTADO=/data/state

cd /app/server
umask 077
{
  printf 'APP_URL="%s"\n' "$APP_URL"
  printf 'BETTER_AUTH_SECRET="%s"\n' "$BETTER_AUTH_SECRET"
  printf 'CRED_KEK_V1="%s"\n' "$CRED_KEK_V1"
  printf 'ADMIN_TOKEN="%s"\n' "$ADMIN_TOKEN"
  # Opcionales: simulador del MH (MH_SIMULADO=1) y URL del MH (MH_BASE_URL).
  if [ -n "${MH_SIMULADO:-}" ]; then printf 'MH_SIMULADO="%s"\n' "$MH_SIMULADO"; fi
  if [ -n "${MH_BASE_URL:-}" ]; then printf 'MH_BASE_URL="%s"\n' "$MH_BASE_URL"; fi
} > .dev.vars

$WRANGLER d1 migrations apply DB --local --persist-to "$ESTADO"
exec $WRANGLER dev --local --ip 0.0.0.0 --port 8788 --persist-to "$ESTADO"
