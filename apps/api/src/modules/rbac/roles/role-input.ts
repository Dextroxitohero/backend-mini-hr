import { copyStringList } from '@app/authz';
import { AppException } from '@app/common';
import type { ErrorDetail } from '@app/common';
import { ROLE_SORTS, decodeRoleCursor } from './role-cursor';
import type { RoleSort } from './role-cursor';
import type { RolePosition, RoleSummary } from './role.repository';

export const ROLE_NAME_MAX_LENGTH = 80;
export const ROLE_DESCRIPTION_MAX_LENGTH = 500;
export const ROLE_TYPES = ['system', 'custom'] as const;
export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
const DEFAULT_SORT: RoleSort = 'name';

/** Cuerpo de `POST /roles`, validado. */
export interface CreateRoleInput {
  readonly name: string;
  readonly description: string | null;
  readonly permissionKeys: readonly string[];
}

/** Cuerpo de `PATCH /roles/{roleId}`, validado: solo los campos enviados. */
export interface UpdateRoleInput {
  readonly name?: string;
  readonly description?: string | null;
}

/** Consulta de `GET /roles`, validada. */
export interface ListRolesInput {
  readonly limit: number;
  readonly sort: RoleSort;
  readonly type?: RoleSummary['type'];
  readonly after?: RolePosition;
}

type Fields = Readonly<Record<string, unknown>>;
type Issues = ErrorDetail[];

/*
 * Validación de contracts/API.md §11.4. Cada función lanza un único
 * `VALIDATION_FAILED` con todos los campos inválidos.
 */

export function parseCreateRole(body: unknown): CreateRoleInput {
  const issues: Issues = [];
  const fields = readBody(
    body,
    ['name', 'description', 'permissionKeys'],
    issues,
  );
  if (fields.name === undefined) {
    issues.push({ field: 'name', issue: 'required' });
  }
  const name = readName(fields.name, issues);
  const description = readDescription(fields.description, issues) ?? null;
  const keys =
    fields.permissionKeys === undefined
      ? []
      : copyStringList(fields.permissionKeys);
  if (!keys) issues.push({ field: 'permissionKeys', issue: 'invalid_type' });
  if (issues.length > 0 || name === undefined || !keys) {
    throw validationFailed(issues);
  }
  return { name, description, permissionKeys: [...new Set(keys)] };
}

export function parseUpdateRole(body: unknown): UpdateRoleInput {
  const issues: Issues = [];
  const fields = readBody(body, ['name', 'description'], issues);
  const name = readName(fields.name, issues);
  const description = readDescription(fields.description, issues);
  if (issues.length > 0) throw validationFailed(issues);
  return {
    ...(name !== undefined && { name }),
    ...(description !== undefined && { description }),
  };
}

/** Los parámetros desconocidos se ignoran; los repetidos son inválidos. */
export function parseListRoles(query: Fields): ListRolesInput {
  const issues: Issues = [];
  const { limit = String(DEFAULT_PAGE_LIMIT), type, cursor } = query;
  const size =
    typeof limit === 'string' && /^\d{1,3}$/.test(limit) ? Number(limit) : 0;
  if (size < 1 || size > MAX_PAGE_LIMIT) {
    issues.push({ field: 'limit', issue: 'out_of_range' });
  }
  const knownType = ROLE_TYPES.find((candidate) => candidate === type);
  if (type !== undefined && !knownType) {
    issues.push({ field: 'type', issue: 'invalid' });
  }
  const { sort: requestedSort = DEFAULT_SORT } = query;
  const sort = ROLE_SORTS.find((candidate) => candidate === requestedSort);
  if (!sort) issues.push({ field: 'sort', issue: 'invalid' });

  // Sin un `sort` válido no se puede interpretar el cursor.
  const after =
    sort && typeof cursor === 'string'
      ? decodeRoleCursor(sort, cursor)
      : undefined;
  if (sort && cursor !== undefined && !after) {
    issues.push({ field: 'cursor', issue: 'invalid' });
  }
  if (issues.length > 0 || !sort) throw validationFailed(issues);
  return { limit: size, sort, type: knownType, after };
}

/** Un cuerpo que no es un objeto JSON, o que falta, no equivale a `{}`. */
function readBody(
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

function readName(value: unknown, issues: Issues): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    issues.push({ field: 'name', issue: 'invalid_type' });
    return undefined;
  }
  const name = value.trim();
  if (name === '') issues.push({ field: 'name', issue: 'blank' });
  if (lengthOf(name) > ROLE_NAME_MAX_LENGTH) {
    issues.push({ field: 'name', issue: 'too_long' });
  }
  if (hasControlCharacter(name)) {
    issues.push({ field: 'name', issue: 'invalid' });
  }
  return name;
}

function readDescription(
  value: unknown,
  issues: Issues,
): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') {
    issues.push({ field: 'description', issue: 'invalid_type' });
    return undefined;
  }
  if (lengthOf(value) > ROLE_DESCRIPTION_MAX_LENGTH) {
    issues.push({ field: 'description', issue: 'too_long' });
  }
  // Admite varias líneas y tabuladores.
  if (hasControlCharacter(value.replace(/[\t\n\r]/g, ''))) {
    issues.push({ field: 'description', issue: 'invalid' });
  }
  return value;
}

/** U+0000–U+001F y U+007F (§11.4). */
const hasControlCharacter = (text: string): boolean =>
  [...text].some((char) => char <= '\u001f' || char === '\u007f');

/** Caracteres Unicode (code points), no unidades UTF-16 (§11.4). */
const lengthOf = (text: string): number => [...text].length;

const validationFailed = (details: readonly ErrorDetail[]): AppException =>
  new AppException('VALIDATION_FAILED', { details });
