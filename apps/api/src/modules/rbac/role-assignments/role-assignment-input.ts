import { isId } from '@app/authz';
import {
  hasControlCharacter,
  readBody,
  validationFailed,
} from '../request-input';
import type { Fields, Issues } from '../request-input';

/** Cuerpo de `POST /role-assignments`, validado. */
export interface AssignRoleInput {
  readonly membershipId: string;
  readonly roleId: string;
}

export function parseAssignRole(body: unknown): AssignRoleInput {
  const issues: Issues = [];
  const fields = readBody(body, ['membershipId', 'roleId'], issues);
  const membershipId = readId(fields, 'membershipId', issues);
  const roleId = readId(fields, 'roleId', issues);
  if (issues.length > 0) throw validationFailed(issues);
  return { membershipId, roleId };
}

/**
 * `membershipId` de `GET /role-assignments`. Los demás parámetros se ignoran;
 * repetido es inválido.
 */
export function parseMembershipId({ membershipId }: Fields): string {
  if (isStorableId(membershipId)) return membershipId;
  const issue = membershipId === undefined ? 'required' : 'invalid';
  throw validationFailed([{ field: 'membershipId', issue }]);
}

/** El id, o `''` si no es válido, que además añade su error a `issues`. */
function readId(
  fields: Fields,
  field: keyof AssignRoleInput,
  issues: Issues,
): string {
  const value = fields[field];
  if (isStorableId(value)) return value;
  issues.push({
    field,
    issue:
      value === undefined
        ? 'required'
        : typeof value === 'string'
          ? 'invalid'
          : 'invalid_type',
  });
  return '';
}

/** Ni vacío ni con caracteres de control: PostgreSQL no admite NUL. */
const isStorableId = (value: unknown): value is string =>
  isId(value) && !hasControlCharacter(value);
