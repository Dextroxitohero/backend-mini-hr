import { hasControlCharacter } from '@app/common';

const MAX_ID_LENGTH = 128;
/**
 * Un recurso compuesto son dos ids de 128 y la barra, `<membershipId>/<roleId>`:
 * 257 (contracts/API.md §13.2).
 */
const MAX_RESOURCE_ID_LENGTH = 2 * MAX_ID_LENGTH + 1;

const isOpaqueId = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' &&
  value !== '' &&
  value.length <= maxLength &&
  !hasControlCharacter(value);

/** Id opaco de un evento: hasta 128 caracteres, sin los de control. */
export const isAuditId = (value: unknown): value is string =>
  isOpaqueId(value, MAX_ID_LENGTH);

/** Igual, para `resourceId`: hasta 257. */
export const isAuditResourceId = (value: unknown): value is string =>
  isOpaqueId(value, MAX_RESOURCE_ID_LENGTH);
