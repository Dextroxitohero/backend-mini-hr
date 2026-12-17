# mini-hr-backend

Backend de Mini HR: monorepo NestJS con tres aplicaciones y librerías internas.
Las specs, el backlog y las decisiones (ADR) viven en el repo `checador` (SDD + Orca).

| Ruta | Rol |
|---|---|
| `apps/gateway` | Gateway REST: único punto de entrada del frontend (routing en BE-01-003). |
| `apps/api` | API interna modular; cada módulo de dominio en `apps/api/src/modules/<modulo>` (P1+). |
| `apps/worker` | Worker sin HTTP público (colas BullMQ en BE-01-010). |
| `libs/common` | Errores, request-id, logging (BE-01-004, BE-01-013). Alias `@app/common`. |
| `libs/config` | Configuración tipada (BE-01-002). Alias `@app/config`. |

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

Variables de entorno: ver `.env.example` (sin secretos). Copia a `.env` local, que no se versiona.
