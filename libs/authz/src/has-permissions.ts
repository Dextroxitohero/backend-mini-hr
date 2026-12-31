import type {
  AuthorizationContext,
  CompanyAccess,
  ContextRole,
} from './authorization-context';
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

export const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/**
 * Copia de una lista de strings, o `undefined` si no lo es. Lee por índice: los
 * huecos cuentan como `undefined` y no se usa ningún método ni iterador propio
 * del array recibido.
 */
export function copyStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const { length } = value;
  const copy = Array.from({ length }, (_, i): unknown => value[i]);
  return copy.every((item) => typeof item === 'string') ? copy : undefined;
}

/**
 * Copia de un alcance de empresa, o `undefined` si no es válido: `restricted`
 * sin empresas, o `unrestricted` con una lista, que se contradice.
 */
export function copyCompanyAccess(value: unknown): CompanyAccess | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, companyIds } = value as Record<string, unknown>;
  if (kind === 'unrestricted') {
    return companyIds === undefined ? { kind } : undefined;
  }
  if (kind !== 'restricted') return undefined;
  const ids = copyStringList(companyIds);
  return ids && ids.length > 0 && ids.every(isId)
    ? { kind, companyIds: ids }
    : undefined;
}

/** `true` si el valor tiene los datos de un rol del contexto. */
export function isContextRole(value: unknown): value is ContextRole {
  if (typeof value !== 'object' || value === null) return false;
  const { id, name, type } = value as Record<keyof ContextRole, unknown>;
  return isId(id) && isId(name) && (type === 'system' || type === 'custom');
}

/** `true` solo si el contexto cumple su tipo en tiempo de ejecución. */
export function isAuthorizationContext(
  value: unknown,
): value is AuthorizationContext {
  if (typeof value !== 'object' || value === null) return false;
  const context = value as Record<keyof AuthorizationContext, unknown>;
  const access = copyCompanyAccess(context.companyAccess);
  return (
    PERMISSION_SCOPES_BY_CONTEXT.has(context.scope) &&
    isId(context.userId) &&
    access !== undefined &&
    (context.scope === 'platform'
      ? context.tenantId === null && access.kind === 'unrestricted'
      : isId(context.tenantId)) &&
    Array.isArray(context.roles) &&
    context.roles.every(isContextRole) &&
    copyStringList(context.permissions) !== undefined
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
  // Se decide solo con copias validadas, no con los arrays recibidos.
  const keys = copyStringList(required);
  const granted = new Set(copyStringList(context.permissions));
  if (!keys || keys.length === 0) return false;
  const scopes = permissionScopesIn(context.scope);
  return keys.every((key) => {
    const permission = catalog.get(key);
    return (
      permission !== undefined &&
      scopes.includes(permission.scope) &&
      granted.has(key)
    );
  });
}
