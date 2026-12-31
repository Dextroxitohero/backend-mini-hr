import { Injectable } from '@nestjs/common';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { AuditSink } from '../audit/audit-sink';
import { recordAudit } from '../audit/record-audit';
import { RoleGrantAuthorizer } from '../role-grant.authorizer';
import { RoleGrantTransactions } from '../role-grant.transactions';
import { tenantIdOf } from '../roles/role-write';

/** Revoca un rol a una membresía. Si ya no lo tenía, no hace nada. */
@Injectable()
export class RevokeRoleUseCase {
  constructor(
    private readonly transactions: RoleGrantTransactions,
    private readonly grants: RoleGrantAuthorizer,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    context: AuthorizationContext,
    membershipId: string,
    roleId: string,
  ): Promise<void> {
    const tenantId = tenantIdOf(context);
    const revoked = await this.transactions.run(tenantId, async (tx) => {
      const role = await tx.roles.findById(tenantId, roleId);
      const membership = await tx.memberships.findById(tenantId, membershipId);
      if (!role || !membership) throw new AppException('NOT_FOUND');
      this.grants.assertCanRevokeRole(context, role, membership);

      const existing = await tx.assignments.find(
        tenantId,
        membershipId,
        roleId,
      );
      if (!existing) return false;
      await this.grants.assertAdministratorRemains(context, role, membership, {
        assigned: true,
        administrators: tx.administrators,
      });
      await tx.assignments.delete(tenantId, membershipId, roleId);
      return true;
    });
    if (revoked) {
      recordAudit(this.audit, context, {
        action: 'role-assignment.delete',
        resourceType: 'role-assignment',
        resourceId: `${membershipId}/${roleId}`,
      });
    }
  }
}
