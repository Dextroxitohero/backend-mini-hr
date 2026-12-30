import { Injectable } from '@nestjs/common';
import { PermissionCatalog, permissionScopesIn } from '@app/authz';
import type { AuthorizationContext, Permission } from '@app/authz';

/** Permisos asignables en el ámbito del contexto activo (contracts/API.md §11.2). */
@Injectable()
export class ListPermissionsUseCase {
  constructor(private readonly catalog: PermissionCatalog) {}

  execute(context: AuthorizationContext): Permission[] {
    return this.catalog.list(permissionScopesIn(context.scope));
  }
}
