import {
  emailSender,
  integer,
  oneOf,
  port,
  resendApiKey,
  secretUrl,
  url,
  utcTimeZone,
  webhookSecret,
} from './fields';
import type { ConfigOf } from './load-config';

export const NODE_ENVS = [
  'development',
  'test',
  'staging',
  'production',
] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

/**
 * Límites de los timeouts de readiness (BE-01-015): cortos para que un
 * orquestador nunca espere más de unos segundos por `GET /ready`.
 */
export const READINESS_TIMEOUT_MIN_MS = 100;
export const READINESS_TIMEOUT_MAX_MS = 5_000;

/**
 * Variables comunes a las tres apps. `NODE_ENV` es obligatoria (sin default)
 * para que un despliegue sin ella no arranque como `development`.
 */
export const baseConfigSchema = {
  NODE_ENV: oneOf(NODE_ENVS, {
    description:
      'Ambiente de ejecución: development, test, staging o production.',
  }),
  TZ: utcTimeZone(),
} as const;

export const gatewayConfigSchema = {
  ...baseConfigSchema,
  GATEWAY_PORT: port({
    default: 3000,
    description: 'Puerto HTTP del Gateway (público).',
  }),
  API_INTERNAL_URL: url({
    protocols: ['http', 'https'],
    description:
      'URL base de la API interna a la que el Gateway reenvía /api/v1 (red privada; sin credenciales).',
  }),
  GATEWAY_PROXY_TIMEOUT_MS: integer({
    min: 1_000,
    max: 120_000,
    default: 15_000,
    description:
      'Tiempo máximo (ms) sin actividad de la API interna antes de responder 502.',
  }),
  GATEWAY_MAX_BODY_BYTES: integer({
    min: 1_024,
    max: 50 * 1_048_576,
    default: 1_048_576,
    description:
      'Tamaño máximo (bytes) del cuerpo que el Gateway acepta y reenvía; más grande responde 413.',
  }),
  GATEWAY_TRUSTED_PROXY_HOPS: integer({
    min: 0,
    max: 10,
    default: 0,
    description:
      'Proxies de confianza delante del Gateway (balanceador de la plataforma). 0 = ignorar X-Forwarded-For del cliente.',
  }),
  GATEWAY_WEBHOOK_RATE_LIMIT: integer({
    min: 1,
    max: 100_000,
    default: 600,
    description:
      'Peticiones por minuto y por IP que el Gateway admite en los webhooks; por encima responde 429. Cada réplica lleva su cuenta.',
  }),
  GATEWAY_READINESS_TIMEOUT_MS: integer({
    min: READINESS_TIMEOUT_MIN_MS,
    max: READINESS_TIMEOUT_MAX_MS,
    default: 2_000,
    description:
      'Tiempo máximo (ms) que GET /ready del Gateway espera a GET /ready de la API interna; si se agota, api/database/redis = down. Debe ser mayor que API_READINESS_TIMEOUT_MS.',
  }),
} as const;

export const apiConfigSchema = {
  ...baseConfigSchema,
  API_PORT: port({
    default: 3001,
    description: 'Puerto HTTP de la API interna (no exponer públicamente).',
  }),
  DATABASE_URL: secretUrl({
    protocols: ['postgres', 'postgresql'],
    description:
      'Conexión a PostgreSQL (postgres[ql]://usuario:contraseña@host:puerto/base). Secreto. Hoy solo la usa GET /ready (conexión TCP al host:puerto); el cliente de datos llega con BE-01-006.',
  }),
  REDIS_URL: secretUrl({
    protocols: ['redis', 'rediss'],
    description:
      'Conexión a Redis (redis[s]://[usuario]:contraseña@host:puerto/db). Secreto. La API la usa en GET /ready (PING).',
  }),
  API_READINESS_TIMEOUT_MS: integer({
    min: READINESS_TIMEOUT_MIN_MS,
    max: READINESS_TIMEOUT_MAX_MS,
    default: 1_000,
    description:
      'Tiempo máximo (ms) de cada comprobación de GET /ready de la API interna (PostgreSQL y Redis, en paralelo); si se agota, la dependencia = down.',
  }),
  EMAIL_WEBHOOK_SECRET: webhookSecret({
    description:
      'Secreto de firma del webhook de Resend (whsec_...). Secreto. Sin él, POST /webhooks/email-provider responde 503 y no acepta ningún aviso.',
  }),
} as const;

/**
 * Reintentos de la cola `email` (BE-07-002). En el peor caso admitido, 8
 * intentos con base de 60 s, las esperas suman 60 x (2^7 - 1) s = 2 h 7 min:
 * muy por debajo de las 24 h que Resend recuerda la clave idempotente.
 */
export const emailQueueConfigSchema = {
  EMAIL_QUEUE_ATTEMPTS: integer({
    min: 1,
    max: 8,
    default: 5,
    description:
      'Intentos totales de envío de cada correo (1 = sin reintentos).',
  }),
  EMAIL_QUEUE_BACKOFF_MS: integer({
    min: 1_000,
    max: 60_000,
    default: 5_000,
    description:
      'Espera (ms) antes del primer reintento de un correo; se duplica en cada reintento.',
  }),
  EMAIL_QUEUE_TTL_MS: integer({
    min: 60_000,
    max: 86_400_000,
    default: 900_000,
    description:
      'Plazo (ms) desde que se encola un correo sin fecha límite propia; al vencer ya no se envía y se borran sus secretos.',
  }),
} as const;

/** El Worker no expone HTTP. Consume colas BullMQ en Redis (BE-01-010). */
export const workerConfigSchema = {
  ...baseConfigSchema,
  REDIS_URL: secretUrl({
    protocols: ['redis', 'rediss'],
    description:
      'Conexión a Redis para BullMQ (redis[s]://[usuario]:contraseña@host:puerto/db). Secreto.',
  }),
  // 8 s: por debajo de los 10 s que Docker espera tras `SIGTERM` antes de
  // `SIGKILL`, para que el aviso llegue a registrarse. Si la plataforma concede
  // más tiempo, se puede subir hasta quedar por debajo de él.
  WORKER_SHUTDOWN_TIMEOUT_MS: integer({
    min: 1_000,
    max: 300_000,
    default: 8_000,
    description:
      'Tiempo máximo (ms) de cierre del Worker tras la señal de apagado; al vencer se registra un aviso y el proceso termina.',
  }),
  RESEND_API_KEY: resendApiKey({
    description:
      'Clave de API de Resend. Secreto. Obligatoria en production; en el resto, sin ella no se envía ningún correo (adaptador nulo).',
  }),
  EMAIL_FROM: emailSender({
    description:
      'Remitente de los correos (usuario@dominio o Nombre <usuario@dominio>). Obligatorio en production y siempre que haya RESEND_API_KEY.',
  }),
  ...emailQueueConfigSchema,
  // Solo del Worker: es quien escribe y purga la DLQ.
  EMAIL_DLQ_RETENTION_DAYS: integer({
    min: 1,
    max: 30,
    default: 14,
    description:
      'Días que se conserva un correo fallido (con su dirección y sus variables) en la DLQ email.dlq.',
  }),
} as const;

export type GatewayConfig = ConfigOf<typeof gatewayConfigSchema>;
export type ApiConfig = ConfigOf<typeof apiConfigSchema>;
export type WorkerConfig = ConfigOf<typeof workerConfigSchema>;

/** Esquemas por app, para documentación y verificación de `.env.example`. */
export const appConfigSchemas = {
  gateway: gatewayConfigSchema,
  api: apiConfigSchema,
  worker: workerConfigSchema,
} as const;
