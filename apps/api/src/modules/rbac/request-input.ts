import { AppException } from '@app/common';
import type { ErrorDetail } from '@app/common';

export type Fields = Readonly<Record<string, unknown>>;
export type Issues = ErrorDetail[];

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
  for (const field of Object.keys(body)) {
    if (!allowed.includes(field)) {
      issues.push({ field, issue: 'unknown_field' });
    }
  }
  return body as Fields;
}

/** U+0000–U+001F y U+007F (contracts/API.md §11.4). */
export const hasControlCharacter = (text: string): boolean =>
  [...text].some((char) => char <= '\u001f' || char === '\u007f');

export const validationFailed = (
  details: readonly ErrorDetail[],
): AppException => new AppException('VALIDATION_FAILED', { details });
