import { isId } from '@app/authz';
import { formatInstant, parseInstant } from '@app/common';
import { roleNameKey } from '../domain/role-name';
import { hasControlCharacter } from '../request-input';
import type {
  RoleListQuery,
  RolePosition,
  RoleSummary,
} from './role.repository';

/** Valores de `sort` (contracts/API.md §11.2). */
export const ROLE_SORTS = ['name', '-name', 'createdAt', '-createdAt'] as const;
export type RoleSort = (typeof ROLE_SORTS)[number];

export const toOrder = (
  sort: RoleSort,
): Pick<RoleListQuery, 'sortBy' | 'descending'> => ({
  sortBy: sort === 'name' || sort === '-name' ? 'name' : 'createdAt',
  descending: sort.startsWith('-'),
});

/**
 * Cursor opaco: el orden y la posición del último rol de la página. No es
 * secreto ni da acceso a nada: el tenant sale siempre del contexto.
 */
export function encodeRoleCursor(sort: RoleSort, last: RoleSummary): string {
  const key =
    toOrder(sort).sortBy === 'name'
      ? roleNameKey(last.name)
      : formatInstant(last.createdAt);
  return Buffer.from(JSON.stringify([sort, key, last.id])).toString(
    'base64url',
  );
}

/** `undefined` si el cursor no es válido o es de otro `sort`. */
export function decodeRoleCursor(
  sort: RoleSort,
  cursor: string,
): RolePosition | undefined {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (!Array.isArray(value) || value.length !== 3) return undefined;
    const [cursorSort, key, id] = value as unknown[];
    if (cursorSort !== sort || !isId(key) || !isId(id)) return undefined;
    // Ningún cursor emitido los lleva, y PostgreSQL no admite NUL.
    if (hasControlCharacter(key) || hasControlCharacter(id)) return undefined;
    if (toOrder(sort).sortBy === 'createdAt') parseInstant(key);
    return { key, id };
  } catch {
    return undefined;
  }
}
