import { Injectable } from '@nestjs/common';
import { PermissionCatalog } from '@app/authz';
import type { AuthorizationContext, Permission } from '@app/authz';
import { authorizePermissionCatalog } from './authorize-permission-catalog';

/** Permisos asignables en el ámbito del contexto activo. */
@Injectable()
export class ListPermissionsUseCase {
  constructor(private readonly catalog: PermissionCatalog) {}

  execute(context: AuthorizationContext | null): Permission[] {
    return this.catalog.list(authorizePermissionCatalog(context));
  }
}
