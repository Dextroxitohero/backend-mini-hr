// Configuración tipada por ambiente con validación fail-fast (BE-01-002).
export {
  FieldError,
  emailSender,
  integer,
  oneOf,
  port,
  resendApiKey,
  secret,
  secretUrl,
  url,
  utcTimeZone,
  webhookSecret,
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
export { resolveEmailSettings } from './email-settings';
export type {
  EmailConfig,
  EmailQueueConfig,
  EmailSettings,
} from './email-settings';
export { loadEnvFile } from './env-file';
export {
  NODE_ENVS,
  READINESS_TIMEOUT_MAX_MS,
  READINESS_TIMEOUT_MIN_MS,
  apiConfigSchema,
  appConfigSchemas,
  baseConfigSchema,
  emailQueueConfigSchema,
  gatewayConfigSchema,
  workerConfigSchema,
} from './app-schemas';
export type {
  ApiConfig,
  GatewayConfig,
  NodeEnv,
  WorkerConfig,
} from './app-schemas';
