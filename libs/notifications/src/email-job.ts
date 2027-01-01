import { parseInstant } from '@app/common';
import { isJobEnvelope, redactSecrets } from '@app/queue';
import { isRecipient } from './email-sender';
import { EmailSendError } from './email-send-error';
import { isTemplateSecret } from './email-templates';

type Values = Readonly<Record<string, string>>;

/** Lo que pide quien encola un correo. */
export interface EmailJobRequest {
  /**
   * UUID (v4 o v7) del mensaje. Junto con el tenant del contexto forma el
   * `jobId` y la clave que recibe el proveedor (`emailMessageKey`).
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
  /**
   * Instante UTC desde el que ya no se envía; como mucho, 24 h después de
   * encolar. Obligatorio con `secrets`: cuando venza el código. Si falta, se usa
   * el plazo de la cola (`EMAIL_QUEUE_TTL_MS`).
   */
  readonly expiresAt?: string;
}

/** Datos del job en Redis. */
export interface EmailJobPayload extends EmailJobRequest {
  readonly expiresAt: string;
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
  'expiresAt',
]);
const UUID_V4_OR_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

function parseExpiresAt(value: unknown): string {
  try {
    return parseInstant(value as string);
  } catch {
    throw invalid('expiresAt');
  }
}

/**
 * ¿Parece un secreto? Por el nombre, porque una plantilla lo declara así, o por
 * ser una URL con credenciales.
 */
function looksSecret([name, text]: [string, string]): boolean {
  return (
    SECRET_VARIABLE.test(name) ||
    isTemplateSecret(name) ||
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
  if (
    typeof idempotencyKey !== 'string' ||
    !UUID_V4_OR_V7.test(idempotencyKey)
  ) {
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
    // El mismo UUID en mayúsculas es el mismo mensaje.
    idempotencyKey: idempotencyKey.toLowerCase(),
    to,
    template,
    templateVersion: Number(templateVersion),
    variables,
    expiresAt: parseExpiresAt(data.expiresAt),
    ...(secrets ? { secrets } : {}),
    ...(data.secretsRemoved ? { secretsRemoved: true } : {}),
  };
}

/**
 * `jobId` y clave del proveedor: `<tenant>/<uuid>`, o solo el UUID sin tenant.
 * Dos tenants con el mismo UUID no comparten correo. `/` no es válido en un
 * tenant, y BullMQ no admite `:`.
 */
export function emailMessageKey(
  tenantId: string | null,
  idempotencyKey: string,
): string {
  return tenantId === null ? idempotencyKey : `${tenantId}/${idempotencyKey}`;
}

/** ¿Pasó ya su `expiresAt`? Unos datos no válidos no caducan: fallan antes. */
export function isEmailJobExpired(data: unknown, now = Date.now()): boolean {
  try {
    const job = parseEmailJob(isJobEnvelope(data) ? data.payload : data);
    return Date.parse(job.expiresAt) <= now;
  } catch {
    return false;
  }
}

/** ¿Es ya lo que deja `deliveredPayload` en un correo enviado? */
function isDeliveredMark(payload: unknown): boolean {
  return (
    isObject(payload) &&
    payload.delivered === true &&
    typeof payload.idempotencyKey === 'string' &&
    UUID_V4_OR_V7.test(payload.idempotencyKey) &&
    Object.keys(payload).length === 2
  );
}

/** ¿Es ya lo que deja `payloadWithoutSecrets` en unos datos no válidos? */
function isInvalidMark(payload: unknown): boolean {
  return (
    isObject(payload) &&
    payload.invalid === true &&
    Object.keys(payload).length === 1
  );
}

function payloadWithoutSecrets(payload: unknown): unknown {
  let job: EmailJobPayload;
  try {
    job = parseEmailJob(payload);
  } catch {
    // No se sabe qué contiene y tampoco se podría reenviar.
    return isInvalidMark(payload) ? payload : { invalid: true };
  }
  if (!job.secrets) return payload;
  const { secrets, ...rest } = job;
  void secrets;
  return { ...rest, secretsRemoved: true };
}

function deliveredPayload(payload: unknown): unknown {
  if (isDeliveredMark(payload) || isInvalidMark(payload)) return payload;
  try {
    const { idempotencyKey } = parseEmailJob(payload);
    return { idempotencyKey, delivered: true };
  } catch {
    return { invalid: true };
  }
}

/**
 * Datos del job (sobre incluido) sin secretos, para la DLQ y para limpiar el
 * job fallido. Devuelve el mismo objeto si no había nada que quitar.
 */
export function withoutEmailSecrets(data: unknown): unknown {
  return mapPayload(data, payloadWithoutSecrets);
}

/**
 * Datos de un job ya enviado (sobre incluido): solo su clave, sin la dirección,
 * las variables ni los secretos. El job se conserva para deduplicar por su id y
 * no se puede volver a enviar. Devuelve el mismo objeto si ya estaba limpio.
 */
export function withoutDeliveredEmail(data: unknown): unknown {
  return mapPayload(data, deliveredPayload);
}

function mapPayload(
  data: unknown,
  clean: (payload: unknown) => unknown,
): unknown {
  if (!isJobEnvelope(data)) return clean(data);
  const payload = clean(data.payload);
  return payload === data.payload
    ? data
    : { v: data.v, meta: data.meta, payload };
}
