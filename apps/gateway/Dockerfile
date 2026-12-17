# syntax=docker/dockerfile:1
#
# mini-hr-backend — Gateway REST (público)
# Build (desde la raíz del repo):  docker build -f apps/gateway/Dockerfile -t mini-hr-gateway .
#
# Variables de entorno: se inyectan al ejecutar (NODE_ENV es obligatoria; ver
# .env.example). La imagen no contiene secretos ni archivos .env.

ARG NODE_VERSION=22.19.0

# --- deps: dependencias completas para compilar --------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# --- build: compila solo esta app ------------------------------------------------
FROM deps AS build
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY apps/gateway ./apps/gateway
COPY libs ./libs
RUN npx nest build gateway

# --- prod-deps: solo dependencias de producción ----------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
  && find node_modules -type d -empty -delete \
  && npm cache clean --force

# --- runtime ---------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
# Servidores en UTC (BE-01-013). NODE_ENV no se fija aquí: la misma imagen corre
# en staging y producción, y la config exige que el entorno la defina.
ENV TZ=UTC
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist/apps/gateway ./dist/apps/gateway
COPY package.json ./
# El código queda como root (solo lectura para la app); el proceso corre sin privilegios.
USER node
# Puerto por defecto; se puede cambiar con GATEWAY_PORT.
EXPOSE 3000
# Forma exec: node recibe SIGTERM directamente (enableShutdownHooks).
CMD ["node", "dist/apps/gateway/apps/gateway/src/main.js"]
