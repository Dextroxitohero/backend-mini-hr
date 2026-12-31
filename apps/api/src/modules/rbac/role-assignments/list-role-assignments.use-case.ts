import { Injectable } from '@nestjs/common';
import { assertSameTenant } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { RoleGrantAuthorizer } from '../role-grant.authorizer';
import { tenantIdOf } from '../roles/role-write';
import {
  MembershipRepository,
  RoleAssignmentRepository,
} from './role-assignment.repository';
import type { RoleAssignment } from './role-assignment.repository';

/** Roles de una membresía; 404 si no existe o está fuera de alcance. */
@Injectable()
export class ListRoleAssignmentsUseCase {
  constructor(
    private readonly memberships: MembershipRepository,
    private readonly assignments: RoleAssignmentRepository,
    private readonly grants: RoleGrantAuthorizer,
  ) {}

  async execute(
    context: AuthorizationContext,
    membershipId: string,
  ): Promise<readonly RoleAssignment[]> {
    const tenantId = tenantIdOf(context);
    const membership = await this.memberships.findById(tenantId, membershipId);
    if (!membership) throw new AppException('NOT_FOUND');
    this.grants.assertCanReadAssignments(context, membership);

    const found = await this.assignments.listByMembership(
      tenantId,
      membership.membershipId,
    );
    // Segunda barrera: una sola asignación ajena anula la respuesta entera.
    for (const assignment of found) assertSameTenant(context, assignment);
    return found;
  }
}
