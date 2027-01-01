# Variables de entorno

Fuente de verdad: los esquemas de `libs/config/src/app-schemas.ts` (`appConfigSchemas`). Cada app
valida su configuración al arrancar con `loadConfig` y **no arranca** (exit 1) si falta una
variable obligatoria o un valor es inválido; el error lista las variables con problema **sin
mostrar valores**. `libs/config/src/app-schemas.spec.ts` comprueba que este documento y
`.env.example` incluyen todas las variables de los esquemas.

- Desarrollo: copia `.env.example` a `.env` (no versionado) y rellena los secretos. Cada app carga
  `.env` si existe, sin sobrescribir variables ya definidas en el entorno.
- Staging/producción: sin `.env`; las variables vienen del entorno de ejecución y los secretos del
  gestor de secretos de la plataforma (X-P0-05).
- Los ejemplos de esta tabla son **ficticios**. Los secretos no tienen default, exigen un valor
  propio y rechazan placeholders como `changeme`; nunca se registran en logs.

## Variables de las apps

| Variable | App | Obligatoria | Secreto | Default | Ejemplo (no real) | Descripción |
|---|---|---|---|---|---|---|
| `NODE_ENV` | gateway, api, worker | sí | no | — | `production` | Ambiente: `development`, `test`, `staging` o `production`. Sin default, para que un despliegue sin ella no arranque como `development`. |
| `TZ` | gateway, api, worker | no | no | — | `UTC` | Zona horaria del proceso. Si se define debe ser `UTC` o `Etc/UTC` (servidores en UTC, `docs/datetime-policy.md`). |
| `GATEWAY_PORT` | gateway | no (default) | no | `3000` | `8080` | Puerto HTTP público del Gateway. |
| `API_INTERNAL_URL` | gateway | sí | no | — | `http://api.internal:3001` | URL base de la API interna (red privada). No admite credenciales embebidas. El Gateway reenvía `/api/v1/*` y `POST /webhooks/email-provider`, y consulta `GET <url>/ready`. |
| `GATEWAY_PROXY_TIMEOUT_MS` | gateway | no (default) | no | `15000` | `20000` | Inactividad máxima (ms, 1000–120000) de la API interna en el proxy antes de responder `502 UPSTREAM_ERROR`. |
| `GATEWAY_MAX_BODY_BYTES` | gateway | no (default) | no | `1048576` | `2097152` | Tamaño máximo del cuerpo (bytes, 1 KiB–50 MiB); más grande responde `413`. |
| `GATEWAY_TRUSTED_PROXY_HOPS` | gateway | no (default) | no | `0` | `1` | Proxies de confianza delante del Gateway (0–10). `0` ignora `X-Forwarded-For` del cliente. |
| `GATEWAY_WEBHOOK_RATE_LIMIT` | gateway | no (default) | no | `600` | `1200` | Peticiones por minuto y por IP (1–100000) en `/webhooks/email-provider`; por encima responde `429` con `Retry-After`. Se cuenta en memoria: cada réplica lleva su cuenta. Una IPv6 cuenta por su prefijo /64. Detrás de un balanceador hay que declarar `GATEWAY_TRUSTED_PROXY_HOPS`; si no, todos los clientes comparten el límite. |
| `GATEWAY_READINESS_TIMEOUT_MS` | gateway | no (default) | no | `2000` | `1500` | Tiempo máximo (ms, 100–5000) que `GET /ready` del Gateway espera la respuesta completa de `GET /ready` de la API interna. Si se agota: `api`, `database` y `redis` = `down`. Debe ser **mayor** que `API_READINESS_TIMEOUT_MS`. |
| `API_PORT` | api | no (default) | no | `3001` | `3001` | Puerto HTTP de la API interna. Solo red privada; no publicar. |
| `DATABASE_URL` | api | sí | **sí** | — | `postgresql://app:<contraseña>@db.example.invalid:5432/minihr` | Conexión a PostgreSQL (`postgres://` o `postgresql://`). Hoy solo la usa `GET /ready` (conexión TCP a host:puerto); el cliente de datos llega con BE-01-006. |
| `REDIS_URL` | api, worker | sí | **sí** | — | `rediss://:<contraseña>@redis.example.invalid:6380/0` | Conexión a Redis (`redis://` o `rediss://` con TLS). Worker: colas BullMQ. API: `PING` de `GET /ready`. |
| `WORKER_SHUTDOWN_TIMEOUT_MS` | worker | no (default) | no | `8000` | `20000` | Tiempo máximo (ms, 1000–300000) de cierre del Worker tras la señal de apagado. Al vencer (p. ej. con Redis caído) registra un aviso y sale con código 1. También corta los jobs largos aunque Redis funcione: quedan en `active` y BullMQ los repetirá, así que hay que ajustarlo al registrar colas con jobs de más de 8 s. Debe ser **menor** que el plazo de la plataforma antes de `SIGKILL` (Docker: 10 s). |
| `RESEND_API_KEY` | worker | en `production` | **sí** | — | `re_<clave>` | Clave de API de Resend. En `production`, sin ella el Worker no arranca. En el resto, sin ella no se envía ningún correo: el adaptador nulo solo registra el intento, con el destino enmascarado. |
| `EMAIL_FROM` | worker | en `production` o si hay `RESEND_API_KEY` | no | — | `Mini HR <no-reply@example.invalid>` | Remitente: `usuario@dominio` o `Nombre <usuario@dominio>`. El dominio debe estar verificado en Resend. |
| `EMAIL_QUEUE_ATTEMPTS` | worker | no (default) | no | `5` | `6` | Intentos totales de envío de cada correo (1–8; `1` = sin reintentos). Solo se reintentan los fallos temporales. |
| `EMAIL_QUEUE_BACKOFF_MS` | worker | no (default) | no | `5000` | `10000` | Espera (ms, 1000–60000) antes del primer reintento de un correo; se duplica en cada uno. Con los valores por defecto las esperas suman 75 s (5, 10, 20 y 40 s); con los máximos de ambas variables, 2 h 7 min. |
| `EMAIL_QUEUE_TTL_MS` | worker | no (default) | no | `900000` | `600000` | Plazo (ms, 60000–86400000) de un correo que se encola sin fecha límite propia (`expiresAt`). Al vencer ya no se envía ni se reintenta, y se borran sus secretos. Lo aplica la app que encola. Si es menor que la suma de esperas de los reintentos, el correo caduca antes de agotarlos. |
| `EMAIL_DLQ_RETENTION_DAYS` | worker | no (default) | no | `14` | `7` | Días (1–30) que se conserva un correo fallido en la DLQ `email.dlq`, con la dirección completa y las variables, contados desde el fallo. Al vencer, la conciliación de la DLQ (cada 5 min, con un Worker en marcha) quita la entrada y el job fallido original. |
| `EMAIL_WEBHOOK_SECRET` | api | no | **sí** | — | `whsec_<clave>` | Secreto de firma del webhook de Resend: `whsec_` y una clave en base64 de al menos 24 bytes. Sin él, en cualquier ambiente, la API arranca con un aviso en el log y `POST /webhooks/email-provider` responde `503` sin aceptar ningún aviso. |
| `API_READINESS_TIMEOUT_MS` | api | no (default) | no | `1000` | `800` | Tiempo máximo (ms, 100–5000) de **cada** comprobación de `GET /ready` de la API (PostgreSQL y Redis corren en paralelo). Si se agota, esa dependencia = `down`. |

«no (default)» significa que la variable puede omitirse y se usa el default; si se define, debe
cumplir su regla (un valor inválido impide arrancar).

## Variables solo de infraestructura local (`compose.yaml`)

No las leen las apps ni `libs/config`; las usa `docker compose` en desarrollo (BE-01-008).

| Variable | Obligatoria | Secreto | Ejemplo (no real) | Descripción |
|---|---|---|---|---|
| `POSTGRES_USER` | sí | no | `minihr` | Usuario del PostgreSQL local. |
| `POSTGRES_DB` | sí | no | `minihr` | Base de datos del PostgreSQL local. |
| `POSTGRES_PASSWORD` | sí | **sí** | — (genera una: `openssl rand -hex 24`) | Contraseña del PostgreSQL local. Debe coincidir con la de `DATABASE_URL`. |
| `POSTGRES_PORT` | no (`5432`) | no | `5432` | Puerto publicado en `127.0.0.1`. |
| `REDIS_PASSWORD` | sí | **sí** | — (genera una) | Contraseña del Redis local. Debe coincidir con la de `REDIS_URL`. |
| `REDIS_PORT` | no (`6379`) | no | `6379` | Puerto publicado en `127.0.0.1`. |

## Añadir una variable

1. Declárala en el esquema de la app en `libs/config/src/app-schemas.ts` (`secret()`/`secretUrl()`
   si es un secreto; nunca con default).
2. Añádela a `.env.example` (vacía si es secreto) y a la tabla de este documento: los tests fallan
   si falta en cualquiera de los dos.
