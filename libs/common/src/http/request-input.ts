import { AppException } from './app-exception';
import type { ErrorDetail } from './app-exception';

export type Fields = Readonly<Record<string, unknown>>;
export type Issues = ErrorDetail[];

/**
 * Máximo de `unknown_field` en `details`: sin él, la respuesta crecería con los
 * campos que envíe el cliente.
 */
export const MAX_UNKNOWN_FIELD_ISSUES = 20;

/**
 * Añade a `issues` un `unknown_field` por cada campo de `value` no admitido, en
 * su orden, hasta {@link MAX_UNKNOWN_FIELD_ISSUES} en toda la petición. Los
 * demás no se detallan, pero la petición ya es inválida.
 */
export function rejectUnknownFields(
  value: object,
  allowed: readonly string[],
  issues: Issues,
  toDetail: (name: string) => ErrorDetail = (field) => ({ field }),
): void {
  const reported = issues.filter(({ issue }) => issue === 'unknown_field');
  Object.keys(value)
    .filter((name) => !allowed.includes(name))
    .slice(0, MAX_UNKNOWN_FIELD_ISSUES - reported.length)
    .forEach((name) =>
      issues.push({ ...toDetail(name), issue: 'unknown_field' }),
    );
}

/**
 * Campos del cuerpo; añade a `issues` los no admitidos. Un cuerpo que no es un
 * objeto JSON, o que falta, no equivale a `{}`.
 */
export function readBody(
  body: unknown,
  allowed: readonly string[],
  issues: Issues,
): Fields {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw validationFailed([{ field: 'body', issue: 'invalid_type' }]);
  }
  rejectUnknownFields(body, allowed, issues);
  return body as Fields;
}

/** U+0000–U+001F y U+007F (contracts/API.md §11.4). */
export const hasControlCharacter = (text: string): boolean =>
  [...text].some((char) => char <= '\u001f' || char === '\u007f');

export const validationFailed = (
  details: readonly ErrorDetail[],
): AppException => new AppException('VALIDATION_FAILED', { details });
