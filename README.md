# mini-hr-backend

Backend de Mini HR: monorepo NestJS con tres aplicaciones y librerías internas.
Las specs, el backlog y las decisiones (ADR) viven en el repo `checador` (SDD + Orca).

| Ruta | Rol |
|---|---|
| `apps/gateway` | Gateway REST: único punto de entrada del frontend. Reenvía `/api/v1/*` y el webhook declarado (`POST /webhooks/email-provider`, con límite por IP) a la API interna en streaming, sanea cabeceras (`x-mini-hr-*` y `X-Forwarded-*` del cliente se descartan) y limita tamaño/tiempo (BE-01-003). |
| `apps/api` | API interna modular; cada módulo de dominio en `apps/api/src/modules/<modulo>` (P1+). |
| `apps/worker` | Worker sin HTTP público; consume colas BullMQ (requiere `REDIS_URL`). |
| `libs/authz` | Autorización (BE-05-002): catálogo central de permisos `<recurso>:<acción>`, validado al arrancar, y puerto del contexto de autorización. Alias `@app/authz`. |
| `libs/common` | `X-Request-Id` + contexto por petición, logs JSON con redacción de secretos y envelope de error del contrato (BE-01-004); política de fechas UTC/civil/IANA (BE-01-013, `docs/datetime-policy.md`). Alias `@app/common`. |
| `libs/config` | Configuración tipada (BE-01-002). Alias `@app/config`. |
| `libs/notifications` | Envío de correo por el puerto `EmailSender`: adaptador de Resend, o nulo (no envía) sin clave fuera de `production` (BE-07-001). Alias `@app/notifications`. |
| `libs/queue` | Redis + BullMQ: 5 intentos con backoff exponencial (2/4/8/16 s) y DLQ `<cola>.dlq` con listar/reprocesar/descartar (BE-01-010). Alias `@app/queue`. |

Reglas de frontera (ADR-002): una app nunca importa código de otra app (lo verifica
ESLint); lo compartido va en `libs/*`. `libs/` es interno y no se comparte con el frontend.

## Requisitos

- Node 22 LTS (`.nvmrc`; `engines` en `package.json`) y npm.

## Scripts

```sh
npm install
npm run build          # compila gateway, api y worker (nest build --all)
npm run typecheck      # tsc --noEmit (strict)
npm run lint           # ESLint (typescript-eslint, type-aware)
npm test               # Jest unitario (ADR-003: sin E2E ni integración)
npm run start:gateway  # GATEWAY_PORT (dev: 3000)
npm run start:api      # API_PORT (dev: 3001)
npm run start:worker
```

## CI

`.github/workflows/backend-ci.yml` (GitHub Actions) se ejecuta en cada PR, en push a `main` e
`integration` y manualmente. Pasos, en orden: `npm ci` → `npm audit --omit=dev --audit-level=high`
→ `npm run lint` → `npm run typecheck` → `npm run test:cov -- --ci` (umbrales de cobertura) →
`npm run build`. Sin E2E, sin servicios Postgres/Redis, sin secretos ni variables de entorno:
ningún paso arranca las apps, así que la config fail-fast no se evalúa. Permisos `contents: read`
y una ejecución por rama (la nueva cancela la anterior). Para reproducirlo en local basta con
lanzar esos mismos comandos sin `.env`.

## Configuración

Cada app valida su configuración al arrancar con `loadConfig` de `@app/config` (esquemas en
`libs/config/src/app-schemas.ts`). Es fail-fast: si falta una variable obligatoria o un valor es
inválido, la app termina con exit 1 y lista los problemas **sin mostrar valores**.
Tabla completa de variables: [`docs/configuration.md`](docs/configuration.md). Healthchecks y
readiness (`/health`, `/ready`): [`docs/health-readiness.md`](docs/health-readiness.md).

- `NODE_ENV` es obligatoria (`development | test | staging | production`).
- `TZ`, si se define, debe ser UTC.
- Los secretos (`secret()`, `secretUrl()`) no admiten default, exigen longitud mínima y rechazan
  placeholders como `changeme`.

Desarrollo: copia `.env.example` a `.env` (no versionado); cada app lo carga si existe, sin
sobrescribir variables ya definidas. En staging/producción las variables vienen del entorno.
