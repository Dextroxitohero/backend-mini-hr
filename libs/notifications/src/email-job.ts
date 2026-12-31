import { isJobEnvelope, redactSecrets } from '@app/queue';
import { isRecipient } from './email-sender';
import { EmailSendError } from './email-send-error';

type Values = Readonly<Record<string, string>>;

/** Lo que pide quien encola un correo. */
export interface EmailJobRequest {
  /**
   * Identifica el mensaje: es el `jobId` y la clave que recibe el proveedor.
   * Única en toda la cola, también entre tenants (p. ej. el UUID del mensaje),
   * y sin datos personales: aparece en los logs.
   */
  readonly idempotencyKey: string;
  readonly to: string;
  readonly template: string;
  /** Fija el contenido aunque se despliegue otra versión entre reintentos. */
  readonly templateVersion: number;
  readonly variables: Values;
  /**
   * OTP, tokens y enlaces que los contengan. Se borran del job al terminar y
   * nunca llegan a la DLQ.
   */
  readonly secrets?: Values;
}

/** Datos del job en Redis. */
export interface EmailJobPayload extends EmailJobRequest {
  /** Tenía secretos y ya se borraron: no se puede volver a enviar. */
  readonly secretsRemoved?: true;
}

const FIELDS = new Set([
  'idempotencyKey',
  'to',
  'template',
  'templateVersion',
  'variables',
  'secrets',
  'secretsRemoved',
]);
// Límites de BullMQ para un `jobId`: sin `:` y no puede ser un entero.
const JOB_KEY = /^(?!\d+$)[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const TEMPLATE = /^[a-z][a-z0-9-]{0,63}$/;
const VARIABLE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SECRET_VARIABLE =
  /otp|token|secret|password|passwd|pwd|code|credential|api_?key|^pin$/i;
const MAX_VALUES = 30;
const MAX_VALUE_LENGTH = 1_000;

function invalid(reason: string): EmailSendError {
  return new EmailSendError('invalid_job', { reason });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseValues(value: unknown, field: string): Values {
  if (!isObject(value)) throw invalid(field);
  const entries = Object.entries(value);
  const valid = entries.every(
    ([name, text]) =>
      VARIABLE.test(name) &&
      typeof text === 'string' &&
      text.length <= MAX_VALUE_LENGTH,
  );
  if (!valid || entries.length > MAX_VALUES) throw invalid(field);
  return Object.fromEntries(entries) as Values;
}

/** ¿Parece un secreto? Por el nombre, o por ser una URL con credenciales. */
function looksSecret([name, text]: [string, string]): boolean {
  return (
    SECRET_VARIABLE.test(name) ||
    (text.includes('://') && redactSecrets(text) !== text)
  );
}

/**
 * Valida los datos de un job, al encolar y al procesar. Rechaza campos de más
 * (p. ej. un cuerpo ya generado) y secretos fuera de `secrets`. El error indica
 * la regla o el campo, nunca un valor.
 */
export function parseEmailJob(data: unknown): EmailJobPayload {
  if (!isObject(data) || Object.keys(data).some((key) => !FIELDS.has(key))) {
    throw invalid('campos');
  }
  const { idempotencyKey, to, template, templateVersion } = data;
  if (typeof idempotencyKey !== 'string' || !JOB_KEY.test(idempotencyKey)) {
    throw invalid('idempotencyKey');
  }
  if (typeof to !== 'string' || !isRecipient(to)) {
    throw new EmailSendError('invalid_recipient');
  }
  if (typeof template !== 'string' || !TEMPLATE.test(template)) {
    throw invalid('template');
  }
  if (!Number.isSafeInteger(templateVersion) || Number(templateVersion) < 1) {
    throw invalid('templateVersion');
  }
  const variables = parseValues(data.variables, 'variables');
  if (Object.entries(variables).some(looksSecret)) {
    throw invalid('hay un secreto en variables');
  }
  const secrets =
    data.secrets === undefined
      ? undefined
      : parseValues(data.secrets, 'secrets');
  if (secrets && Object.keys(secrets).some((name) => name in variables)) {
    throw invalid('nombre repetido');
  }
  if (data.secretsRemoved !== undefined && data.secretsRemoved !== true) {
    throw invalid('campos');
  }
  return {
    idempotencyKey,
    to,
    template,
    templateVersion: Number(templateVersion),
    variables,
    ...(secrets ? { secrets } : {}),
    ...(data.secretsRemoved ? { secretsRemoved: true } : {}),
  };
}

function payloadWithoutSecrets(payload: unknown): unknown {
  let job: EmailJobPayload;
  try {
    job = parseEmailJob(payload);
  } catch {
    // No se sabe qué contiene y tampoco se podría reenviar.
    return { invalid: true };
  }
  if (!job.secrets) return payload;
  const { secrets, ...rest } = job;
  void secrets;
  return { ...rest, secretsRemoved: true };
}

/**
 * Datos del job (sobre incluido) sin secretos, para la DLQ y para limpiar el
 * job terminado. Devuelve el mismo objeto si no había nada que quitar.
 */
export function withoutEmailSecrets(data: unknown): unknown {
  if (!isJobEnvelope(data)) return payloadWithoutSecrets(data);
  const payload = payloadWithoutSecrets(data.payload);
  return payload === data.payload
    ? data
    : { v: data.v, meta: data.meta, payload };
}
