import type { AuthorizationContext } from './authorization-context';

/**
 * Decide si un contexto cumple los permisos de una ruta. `PermissionsGuard` lo
 * inyecta por esta clase; en runtime es `AccessPolicy`.
 *
 * El guard solo concede el acceso con un `true` exacto.
 */
export abstract class PermissionEvaluator {
  abstract isGranted(
    context: AuthorizationContext,
    required: readonly string[],
  ): boolean | Promise<boolean>;
}
