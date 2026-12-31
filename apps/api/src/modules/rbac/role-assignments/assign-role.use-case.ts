import { Injectable } from '@nestjs/common';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { AuditSink } from '../audit/audit-sink';
import { recordAudit } from '../audit/record-audit';
import { RoleGrantAuthorizer } from '../role-grant.authorizer';
import { RoleGrantTransactions } from '../role-grant.transactions';
import { tenantIdOf } from '../roles/role-write';
import type { AssignRoleInput } from './role-assignment-input';
import type { RoleAssignment } from './role-assignment.repository';

export interface AssignRoleResult {
  readonly assignment: RoleAssignment;
  /** `false` si la membresía ya tenía el rol. */
  readonly created: boolean;
}

/** Asigna un rol a una membresía, también a la del propio actor. */
@Injectable()
export class AssignRoleUseCase {
  constructor(
    private readonly transactions: RoleGrantTransactions,
    private readonly grants: RoleGrantAuthorizer,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    context: AuthorizationContext,
    { membershipId, roleId }: AssignRoleInput,
  ): Promise<AssignRoleResult> {
    const tenantId = tenantIdOf(context);
    const result = await this.transactions.run(
      tenantId,
      async (tx): Promise<AssignRoleResult> => {
        const role = await tx.roles.findById(tenantId, roleId);
        const membership = await tx.memberships.findById(
          tenantId,
          membershipId,
        );
        if (!role || !membership) throw new AppException('NOT_FOUND');
        this.grants.assertCanAssignRole(context, role, membership);

        const existing = await tx.assignments.find(
          tenantId,
          membershipId,
          roleId,
        );
        if (existing) return { assignment: existing, created: false };
        const assignment = await tx.assignments.create(tenantId, {
          membershipId,
          roleId,
          assignedBy: context.userId,
        });
        return { assignment, created: true };
      },
    );
    if (result.created) {
      recordAudit(this.audit, context, {
        action: 'role-assignment.create',
        resourceType: 'role-assignment',
        resourceId: `${membershipId}/${roleId}`,
      });
    }
    return result;
  }
}
