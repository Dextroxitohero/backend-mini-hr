// Configuración tipada por ambiente con validación fail-fast (BE-01-002).
export {
  FieldError,
  integer,
  oneOf,
  port,
  secret,
  secretUrl,
  url,
  utcTimeZone,
} from './fields';
export type { FieldSpec } from './fields';
export {
  ConfigValidationError,
  describeSchema,
  loadConfig,
} from './load-config';
export type {
  ConfigIssue,
  ConfigOf,
  ConfigSchema,
  Env,
  VariableDoc,
} from './load-config';
export { loadEnvFile } from './env-file';
export {
  NODE_ENVS,
  READINESS_TIMEOUT_MAX_MS,
  READINESS_TIMEOUT_MIN_MS,
  apiConfigSchema,
  appConfigSchemas,
  baseConfigSchema,
  gatewayConfigSchema,
  workerConfigSchema,
} from './app-schemas';
export type {
  ApiConfig,
  GatewayConfig,
  NodeEnv,
  WorkerConfig,
} from './app-schemas';
