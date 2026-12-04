# syntax=docker/dockerfile:1
#
# Imagen de Open Factura. Ejecuta el Worker (API REST, MCP, webhooks) con
# `wrangler dev --local` (workerd), con la base D1 persistida en /data/state. No
# necesita cuenta de Cloudflare. Para desplegarla en Kubernetes, ver
# deploy/helm/openfactura/README.md.
#
# Construir desde la raíz del repositorio (límite de memoria opcional):
#   docker build --memory 4g -t openfactura:0.3.0 .
#
# Bun 1.4.4 (la versión de la CI) instala las dependencias y compila `shared`. El tiempo de
# ejecución es Node, porque wrangler no reenvía peticiones bajo Bun
# (oven-sh/bun#39247). Las imágenes base están fijadas por digest.

# Bun 1.4.4, sólo para `bun install --frozen-lockfile`.
FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS bun

FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun

# workerd comprueba el almacén de certificados del sistema al arrancar.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Sin telemetría de wrangler ni preguntas interactivas.
ENV WRANGLER_SEND_METRICS=false \
    CI=1 \
    NODE_ENV=production

# Punto de entrada: escribe .dev.vars desde el entorno y arranca wrangler.
COPY --chmod=0755 deploy/docker/entrypoint.sh /usr/local/bin/openfactura-entrypoint

RUN mkdir -p /app /data/state && chown -R node:node /app /data

WORKDIR /app
COPY --chown=node:node . /app/
USER node

RUN bun install --frozen-lockfile

# El servidor importa el paquete `shared` por su dist/.
RUN cd /app/shared && bun run build && test -f dist/index.js

EXPOSE 8788
ENTRYPOINT ["/usr/local/bin/openfactura-entrypoint"]
