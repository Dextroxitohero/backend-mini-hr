import type { TargetMembership } from '../domain/role-grant.policy';

/** Rol asignado a una membresía (contracts/API.md §11.1), con su tenant. */
export interface RoleAssignment {
  readonly tenantId: string;
  readonly membershipId: string;
  readonly roleId: string;
  readonly assignedAt: Date;
  /** Usuario que lo asignó. */
  readonly assignedBy: string;
}

/**
 * Puerto de lectura de membresías hasta que exista 04-users. Una de otro tenant,
 * o de plataforma, es como una que no existe.
 */
export abstract class MembershipRepository {
  abstract findById(
    tenantId: string,
    membershipId: string,
  ): Promise<TargetMembership | null>;
}

/** Puerto de lectura de asignaciones. Las escrituras van en `RoleGrantTransactions`. */
export abstract class RoleAssignmentRepository {
  /** Todas las de la membresía en ese tenant, por `assignedAt` y `roleId`. */
  abstract listByMembership(
    tenantId: string,
    membershipId: string,
  ): Promise<readonly RoleAssignment[]>;
}
