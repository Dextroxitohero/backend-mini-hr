import { oneOf, port, secretUrl, utcTimeZone } from './fields';
import type { ConfigOf } from './load-config';

export const NODE_ENVS = [
  'development',
  'test',
  'staging',
  'production',
] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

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
} as const;

export const apiConfigSchema = {
  ...baseConfigSchema,
  API_PORT: port({
    default: 3001,
    description: 'Puerto HTTP de la API interna (no exponer públicamente).',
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
