import { Injectable } from '@nestjs/common';
import type { AuthorizationContext } from './authorization-context';
import { hasPermissions } from './has-permissions';
import { PermissionCatalog } from './permission-catalog';

/**
 * Decide si un contexto cumple los permisos de una ruta. `PermissionsGuard` lo
 * inyecta por esta clase: es el punto de extensión para el resolutor de
 * permiso efectivo (BE-05-004), que sustituye el proveedor en `AuthzModule`
 * sin tocar el guard ni los decorators.
 *
 * El guard solo concede el acceso con un `true` exacto.
 */
export abstract class PermissionEvaluator {
  abstract isGranted(
    context: AuthorizationContext,
    required: readonly string[],
  ): boolean | Promise<boolean>;
}

/** Evalúa con los permisos que ya trae el contexto. */
@Injectable()
export class ContextPermissionEvaluator extends PermissionEvaluator {
  constructor(private readonly catalog: PermissionCatalog) {
    super();
  }

  isGranted(
    context: AuthorizationContext,
    required: readonly string[],
  ): boolean {
    return hasPermissions(context, required, this.catalog);
  }
}
