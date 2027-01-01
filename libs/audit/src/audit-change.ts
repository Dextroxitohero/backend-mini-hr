export const AUDIT_CHANGE_KINDS = Object.freeze([
  'set',
  'unset',
  'updated',
  'added',
  'removed',
] as const);

export type AuditChangeKind = (typeof AUDIT_CHANGE_KINDS)[number];

/**
 * Qué campo cambió y cómo (12-audit, regla 2). No hay dónde poner el valor, ni
 * el anterior ni el nuevo: un campo sensible solo aparece por su nombre.
 */
export interface AuditChange {
  readonly field: string;
  readonly change: AuditChangeKind;
}

export const MAX_AUDIT_CHANGES = 100;
export const MAX_AUDIT_FIELD_LENGTH = 64;

/**
 * Identificador: empieza en minúscula y admite segmentos con `.`, `/` o `-`
 * (`permissions`, `address.city`, `password-recovery/email`). Sin espacios, `@`
 * ni caracteres de control. No distingue un nombre de un valor que se le
 * parezca: el nombre lo pone siempre el código, nunca el cliente.
 */
const FIELD_FORMAT = /^[a-z][A-Za-z0-9_]*(?:[./-][A-Za-z0-9_]+)*$/;

const isAuditField = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAX_AUDIT_FIELD_LENGTH &&
  FIELD_FORMAT.test(value);

const isChangeKind = (value: unknown): value is AuditChangeKind =>
  (AUDIT_CHANGE_KINDS as readonly unknown[]).includes(value);

/**
 * Copia con solo `field` y `change`, o `undefined` si la lista o alguno de sus
 * elementos no es válido.
 */
export function copyAuditChanges(value: unknown): AuditChange[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_AUDIT_CHANGES) {
    return undefined;
  }
  const copy: AuditChange[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null) return undefined;
    const { field, change } = item as Record<keyof AuditChange, unknown>;
    if (!isAuditField(field) || !isChangeKind(change)) return undefined;
    copy.push({ field, change });
  }
  return copy;
}
