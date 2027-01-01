import type { WorkerConfig } from './app-schemas';
import { ConfigIssue, ConfigValidationError } from './load-config';

export type EmailConfig = Pick<
  WorkerConfig,
  'NODE_ENV' | 'RESEND_API_KEY' | 'EMAIL_FROM'
>;

export type EmailQueueConfig = Pick<
  WorkerConfig,
  'EMAIL_QUEUE_ATTEMPTS' | 'EMAIL_QUEUE_BACKOFF_MS' | 'EMAIL_DLQ_RETENTION_DAYS'
>;

export type EmailSettings =
  | { readonly provider: 'null' }
  | {
      readonly provider: 'resend';
      readonly apiKey: string;
      readonly from: string;
    };

/**
 * Proveedor de correo según el ambiente. Sin clave solo se admite el adaptador
 * nulo fuera de `production`; con clave, el remitente es obligatorio siempre.
 * Lanza `ConfigValidationError` (sin valores) y el Worker no arranca.
 */
export function resolveEmailSettings(config: EmailConfig): EmailSettings {
  const { NODE_ENV, RESEND_API_KEY: apiKey, EMAIL_FROM: from } = config;
  if (!apiKey && NODE_ENV !== 'production') return { provider: 'null' };
  if (apiKey && from) return { provider: 'resend', apiKey, from };

  const issues: ConfigIssue[] = [];
  if (!apiKey) {
    issues.push({
      key: 'RESEND_API_KEY',
      reason: 'es obligatoria en production',
    });
  }
  if (!from) {
    issues.push({
      key: 'EMAIL_FROM',
      reason: 'es obligatorio en production y siempre que haya RESEND_API_KEY',
    });
  }
  throw new ConfigValidationError(issues);
}
