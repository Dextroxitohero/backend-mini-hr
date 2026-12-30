import type { AuthorizationContext } from './authorization-context';
import type { PermissionScope } from './permission';
import type { PermissionCatalog } from './permission-catalog';

/** Ámbito de un contexto activo (contracts/API.md §11.1). */
export type ContextScope = AuthorizationContext['scope'];

export const CONTEXT_SCOPES = [
  'platform',
  'tenant',
  'self',
] as const satisfies readonly ContextScope[];

/**
 * Ámbitos de permiso que valen en cada contexto. Plataforma y tenant son
 * disjuntos (ADR-008); un contexto `self` solo usa permisos `self`.
 */
const PERMISSION_SCOPES_BY_CONTEXT: ReadonlyMap<
  unknown,
  readonly PermissionScope[]
> = new Map<ContextScope, readonly PermissionScope[]>([
  ['platform', ['platform']],
  ['tenant', ['tenant', 'company', 'self']],
  ['self', ['self']],
]);

/** Ámbitos de permiso que valen en el contexto; vacío si es desconocido. */
export function permissionScopesIn(
  scope: ContextScope,
): readonly PermissionScope[] {
  return PERMISSION_SCOPES_BY_CONTEXT.get(scope) ?? [];
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/** `Array.from` convierte los huecos en `undefined`; `every` los saltaría. */
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  Array.from<unknown>(value).every((item) => typeof item === 'string');

/** `true` solo si el contexto cumple su tipo en tiempo de ejecución. */
export function isAuthorizationContext(
  value: unknown,
): value is AuthorizationContext {
  if (typeof value !== 'object' || value === null) return false;
  const context = value as Record<keyof AuthorizationContext, unknown>;
  return (
    PERMISSION_SCOPES_BY_CONTEXT.has(context.scope) &&
    isId(context.userId) &&
    (context.scope === 'platform'
      ? context.tenantId === null
      : isId(context.tenantId)) &&
    isStringList(context.companyIds) &&
    isStringList(context.permissions)
  );
}

/**
 * `true` si el contexto tiene **todos** los permisos requeridos. Deniega ante
 * un contexto fuera de tipo, una lista vacía, un permiso que no esté en el
 * catálogo o uno cuyo ámbito no valga en el contexto, aunque lo declare.
 */
export function hasPermissions(
  context: unknown,
  required: readonly string[],
  catalog: PermissionCatalog,
): boolean {
  if (!isAuthorizationContext(context)) return false;
  if (!isStringList(required) || required.length === 0) return false;
  const scopes = permissionScopesIn(context.scope);
  return required.every((key) => {
    const permission = catalog.get(key);
    return (
      permission !== undefined &&
      scopes.includes(permission.scope) &&
      context.permissions.includes(key)
    );
  });
}
