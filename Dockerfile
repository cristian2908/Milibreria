# Mi Biblioteca: app completa (API + inicio de sesión + frontend) en una imagen.
#   docker build -t mi-biblioteca .
# Los secretos llegan por el .env (env_file en docker-compose), nunca dentro de la imagen.

# 1) Compilar el frontend
FROM node:22-alpine AS frontend
WORKDIR /app/estanteria
COPY estanteria/package.json estanteria/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY estanteria/ ./
RUN npm run build:app

# 2) Servidor
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3000 \
    FRONTEND_DIR=/app/estanteria/dist-app \
    PORTADAS_DIR=/app/api/portadas
WORKDIR /app/api
COPY api/package.json api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY api/ ./
COPY --from=frontend /app/estanteria/dist-app /app/estanteria/dist-app
RUN mkdir -p /app/api/portadas && chown -R node:node /app/api/portadas
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/api/salud >/dev/null || exit 1
CMD ["node", "server.js"]
