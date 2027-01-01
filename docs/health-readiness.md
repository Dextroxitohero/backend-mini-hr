# Health y readiness

Contrato público: `contracts/API.md` §8 (repo de specs). Implementación: BE-01-015
(`apps/gateway/src/health`, `apps/api/src/health`). Variables: ver
[`configuration.md`](./configuration.md).

## Resumen

| App | Ruta | Expuesta a | Consulta dependencias | Respuestas |
|---|---|---|---|---|
| Gateway | `GET /health` | público (orquestador, balanceador) | no | `200 {"status":"ok"}` |
| Gateway | `GET /ready` | público | API interna (que comprueba PostgreSQL y Redis) | `200` / `503`, cuerpo de readiness |
| API interna | `GET /health` | solo red interna | no | `200 {"status":"ok"}` |
| API interna | `GET /ready` | solo red interna (la consulta el Gateway) | PostgreSQL y Redis | `200` / `503`, cuerpo de readiness |
| Worker | — | — | — | Sin HTTP (BE-01-010). Su liveness es el proceso; pendiente si el orquestador lo exige. |

Reglas comunes:

- Sin autenticación y sin versión: **no** llevan `/api/v1` (en la API interna se excluyen del
  prefijo en `apps/api/src/openapi/api-version.ts`). El proxy del Gateway solo reenvía `/api/v1/*` y
  la ruta exacta del webhook declarado (`/webhooks/email-provider`), así que `/health` y `/ready` de la API interna **no** son alcanzables desde fuera a través del
  Gateway.
- Todas las respuestas llevan `X-Request-Id` (middleware de `libs/common`): el del cliente si es
  válido; si no, uno nuevo. El Gateway lo reenvía a `GET /ready` de la API para correlacionar logs.
- `Cache-Control: no-store` y **sin caché** en el servidor: cada `/ready` vuelve a comprobar las
  dependencias, para que una caída no quede oculta.
- El cuerpo nunca incluye hostnames, URLs, puertos, versiones ni mensajes de error de las
  dependencias. Los logs de una comprobación fallida solo registran el nombre de la comprobación y
  un motivo genérico (`timeout`, `error`, `unreachable`, `unexpected_status`, `invalid_body`).
- `503` de `/ready` usa el **cuerpo de readiness**, no el envelope de error (§5), para que los
  orquestadores lo lean igual en ambos casos.

## Liveness: `GET /health`

Indica que el proceso está vivo y atiende HTTP. No consulta dependencias: una caída de PostgreSQL o
Redis **no** debe reiniciar el proceso (eso lo decide readiness).

```json
{ "status": "ok" }
```

## Readiness del Gateway: `GET /ready`

```json
{ "status": "ready", "checks": { "api": "up", "database": "up", "redis": "up" } }
```

```json
{ "status": "not_ready", "checks": { "api": "up", "database": "down", "redis": "up" } }
```

- `200` y `status: "ready"` solo si `api`, `database` y `redis` son `up`; en cualquier otro caso
  `503` y `status: "not_ready"`.
- `checks.*` ∈ {`up`, `down`}. Lista cerrada en v0.

Cómo se calcula (`HttpApiReadinessClient`):

1. El Gateway llama a `GET <API_INTERNAL_URL>/ready` con un límite total de
   `GATEWAY_READINESS_TIMEOUT_MS` (conexión, respuesta y cuerpo).
2. Si la API responde `200` o `503` con un cuerpo válido (`checks.database` y `checks.redis` en
   `up`/`down`): `api = up` y se copian **solo** esos dos valores (nunca el cuerpo de la API).
3. En cualquier otro caso (timeout, conexión rechazada, otro estado HTTP, cuerpo inválido):
   `api = down`, **`database = down` y `redis = down`**.

**Decisión (BE-01-015):** si la API interna no responde, el Gateway no puede saber el estado de
PostgreSQL ni de Redis, porque solo la API los comprueba. En lugar de inventar `up` o añadir valores
fuera del contrato (`unknown`), se informan como `down` (fail-closed). Para diagnosticar, `api: down`
indica que el problema está en la API o en la red hacia ella; los logs del Gateway tienen el motivo.

## Readiness de la API interna: `GET /ready`

Contrato interno de BE (no publicado en `contracts/API.md`):

```json
{ "status": "ready", "checks": { "database": "up", "redis": "up" } }
```

- `200` si las dos comprobaciones pasan; si no, `503` con el mismo cuerpo y `status: "not_ready"`.
- Las comprobaciones corren **en paralelo**, cada una con `API_READINESS_TIMEOUT_MS`. Una
  comprobación que no termina a tiempo cuenta como `down` y se aborta (cierra su conexión).
- Están detrás del puerto `DependencyProbe` (`apps/api/src/health/dependency-probe.ts`); cambiar la
  implementación no cambia el controlador ni el contrato.

| Check | Implementación actual | Qué demuestra | Limitación |
|---|---|---|---|
| `database` | `TcpConnectProbe`: conexión TCP al host:puerto de `DATABASE_URL` y cierre inmediato. | PostgreSQL acepta conexiones en ese puerto. | **No** prueba credenciales ni consultas. Sin cliente Postgres hasta BE-01-006 (ADR-005); allí se sustituye por un `SELECT 1` con el cliente de datos detrás del mismo puerto. |
| `redis` | `RedisPingProbe`: conexión `ioredis` efímera, `PING` (espera `PONG`) y desconexión. Sin reintentos ni cola offline. | Redis acepta la autenticación de `REDIS_URL` y responde. | Abre una conexión por comprobación (coste mínimo a la frecuencia de un orquestador). |

## Timeouts

| Variable | Default | Rango | Ámbito |
|---|---|---|---|
| `API_READINESS_TIMEOUT_MS` | `1000` | 100–5000 | Cada comprobación de la API (en paralelo). |
| `GATEWAY_READINESS_TIMEOUT_MS` | `2000` | 100–5000 | Llamada completa del Gateway a `/ready` de la API. |

`GATEWAY_READINESS_TIMEOUT_MS` debe ser mayor que `API_READINESS_TIMEOUT_MS` (con margen para la red),
para que, si una dependencia cuelga, el Gateway reciba el `503` de la API con la dependencia
concreta en `down` en lugar de agotar su propio tiempo y marcar todo `down`. Las dos variables viven
en apps distintas y no se valida la relación entre ellas: revísala al cambiarlas. El tiempo del
orquestador para la sonda (p. ej. `timeoutSeconds`) debe ser mayor que
`GATEWAY_READINESS_TIMEOUT_MS`.

## Uso desde un orquestador

- **Liveness** → `GET /health` del Gateway (y de la API en la red interna). Reiniciar solo si falla
  varias veces seguidas.
- **Readiness** → `GET /ready` del Gateway. Sacar del balanceo mientras responda `503`; no
  reiniciar por ello.
- Ejemplo de comprobación manual:

  ```sh
  curl -i http://127.0.0.1:3000/health
  curl -i http://127.0.0.1:3000/ready
  ```

## Pruebas

Jest unitario (ADR-003), sin servicios externos: sondas falsas y servidores locales efímeros.

- `apps/gateway/src/health/*.spec.ts`: `/health` sin consultar la API; `/ready` 200 con el cuerpo
  exacto; dependencia caída → `503` con `down`; API caída o que no responde a tiempo → `api: down`;
  estados y cuerpos inválidos → `down`; `X-Request-Id` en todas las respuestas y reenviado a la API;
  logs sin host ni mensaje original.
- `apps/api/src/health/*.spec.ts`: `/ready` 200/503 por dependencia, timeout → `down`, sin caché,
  sin prefijo `/api/v1`, cuerpo y logs sin detalles de la dependencia, cierre de sockets/clientes de
  las sondas al terminar o al abortar.
