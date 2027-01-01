import { Injectable } from '@nestjs/common';
import { AuditSink } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { permissionChanges } from '../domain/role-grant.policy';
import { recordRoleAudit } from '../record-role-audit';
import { RoleGrantAuthorizer } from '../role-grant.authorizer';
import { RoleGrantTransactions } from '../role-grant.transactions';
import { tenantIdOf } from './role-write';
import type { RoleDetail } from './role.repository';

/** Sustituye los permisos de un rol `custom` por un conjunto completo. */
@Injectable()
export class ChangeRolePermissionsUseCase {
  constructor(
    private readonly transactions: RoleGrantTransactions,
    private readonly grants: RoleGrantAuthorizer,
    private readonly audit: AuditSink,
  ) {}

  /** `permissionKeys` no lleva claves repetidas. */
  async execute(
    context: AuthorizationContext,
    roleId: string,
    permissionKeys: readonly string[],
  ): Promise<RoleDetail> {
    const tenantId = tenantIdOf(context);
    const { role, changes } = await this.transactions.run(
      tenantId,
      async (tx) => {
        const current = await tx.roles.findById(tenantId, roleId);
        if (!current) throw new AppException('NOT_FOUND');
        this.grants.assertCanChangePermissions(
          context,
          current,
          permissionKeys,
        );
        // El mismo conjunto no cambia nada: ni `updatedAt` ni la auditoría.
        if (sameKeys(current.permissionKeys, permissionKeys)) {
          return { role: current, changes: null };
        }
        return {
          role: await tx.roles.replacePermissions(
            tenantId,
            current.id,
            permissionKeys,
          ),
          changes: permissionChanges(current.permissionKeys, permissionKeys),
        };
      },
    );
    if (changes) {
      recordRoleAudit(this.audit, context, {
        action: 'role.permissions.update',
        resourceType: 'role',
        resourceId: role.id,
        changes,
      });
    }
    return role;
  }
}

/** Mismas claves, en cualquier orden. */
const sameKeys = (
  current: readonly string[],
  next: readonly string[],
): boolean =>
  current.length === next.length && next.every((key) => current.includes(key));
