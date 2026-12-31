import { CONTEXT_SCOPES } from './has-permissions';
import type { ContextScope } from './has-permissions';

/** Permisos exigidos en un ámbito, o en cualquiera si `scope` no está. */
export interface PermissionAlternative {
  readonly scope?: ContextScope;
  readonly permissions: readonly string[];
}

/**
 * Acceso declarado por una ruta con `@Public`, `@RequireSession` o
 * `@RequirePermissions`.
 */
export type RouteAccess =
  | { readonly kind: 'public' }
  | { readonly kind: 'session' }
  | {
      readonly kind: 'permissions';
      readonly alternatives: readonly PermissionAlternative[];
    };

/** Permisos exigidos según el ámbito del contexto activo. */
export type PermissionsByScope = Partial<
  Record<ContextScope, string | readonly string[]>
>;

const ROUTE_ACCESS_METADATA = Symbol('ROUTE_ACCESS_METADATA');

/** Acceso declarado por un handler; `undefined` si no declara ninguno. */
export function getRouteAccess(handler: object): RouteAccess | undefined {
  return Reflect.getOwnMetadata(ROUTE_ACCESS_METADATA, handler) as
    RouteAccess | undefined;
}

/**
 * Ruta sin sesión ni permisos. Solo para rutas operativas o que deban
 * funcionar sin sesión.
 */
export function Public(): MethodDecorator {
  return declareAccess({ kind: 'public' });
}

/**
 * Ruta que exige una sesión con contexto válido, pero ningún permiso. Solo para
 * lo que cualquier usuario puede ver de sí mismo: no comprueba nada más.
 */
export function RequireSession(): MethodDecorator {
  return declareAccess({ kind: 'session' });
}

/**
 * Permisos que exige una ruta. Se declara en cada método, no en la clase: un
 * método sin decorador responde 403.
 *
 * - `@RequirePermissions('roles:read', 'audit:read')` exige todos.
 * - `@RequirePermissions({ tenant: 'permissions:read', platform:
 *   'platform-permissions:read' })` exige los del ámbito del contexto activo
 *   (todos, si es una lista); un ámbito que no aparece responde 403.
 *
 * Un permiso que no esté en el catálogo, o que no valga en su ámbito, impide
 * arrancar.
 */
export function RequirePermissions(
  ...permissions: [string, ...string[]]
): MethodDecorator;
export function RequirePermissions(
  byScope: PermissionsByScope,
): MethodDecorator;
export function RequirePermissions(
  ...args: [PermissionsByScope] | string[]
): MethodDecorator {
  const [first, ...rest] = args;
  if (typeof first === 'object' && rest.length > 0) {
    throw new Error(
      '@RequirePermissions por ámbito no admite argumentos adicionales',
    );
  }
  const alternatives =
    typeof first === 'object' && first !== null
      ? Object.entries(first).map(([scope, permissions]) =>
          toAlternative([permissions].flat(), scope),
        )
      : [toAlternative(args as string[])];
  if (alternatives.length === 0) {
    throw new Error('@RequirePermissions exige al menos un ámbito');
  }
  return declareAccess({ kind: 'permissions', alternatives });
}

function toAlternative(
  permissions: readonly string[],
  scope?: string,
): PermissionAlternative {
  if (
    permissions.length === 0 ||
    permissions.some((key) => typeof key !== 'string')
  ) {
    throw new Error('@RequirePermissions exige al menos un permiso');
  }
  if (scope === undefined) return { permissions };
  const known = CONTEXT_SCOPES.find((candidate) => candidate === scope);
  if (!known) {
    throw new Error(`@RequirePermissions: ámbito desconocido "${scope}"`);
  }
  return { scope: known, permissions };
}

function declareAccess(access: RouteAccess): MethodDecorator {
  return (target, propertyKey, descriptor) => {
    const handler = descriptor.value as object;
    // Con dos declaraciones ganaría la de arriba sin avisar. Se mira también por
    // clase y método: un decorador intermedio puede haber sustituido la función.
    if (
      getRouteAccess(handler) ||
      Reflect.hasOwnMetadata(ROUTE_ACCESS_METADATA, target, propertyKey)
    ) {
      throw new Error(
        `${target.constructor.name}.${String(propertyKey)} declara su acceso más de una vez`,
      );
    }
    Reflect.defineMetadata(ROUTE_ACCESS_METADATA, access, handler);
    Reflect.defineMetadata(ROUTE_ACCESS_METADATA, access, target, propertyKey);
  };
}
