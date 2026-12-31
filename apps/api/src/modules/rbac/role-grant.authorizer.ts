import { Injectable, Logger } from '@nestjs/common';
import { PermissionCatalog, isAuthorizationContext } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { AppException, RequestContext } from '@app/common';
import type { ActiveAdministratorRepository } from './active-administrator.repository';
import { AuditSink } from './audit/audit-sink';
import type { DeniedAuditEvent } from './audit/audit-sink';
import { isAdministratorRole } from './domain/administrator-role';
import type { AdministratorCandidate } from './domain/administrator-role';
import { rbacException } from './domain/rbac-errors';
import {
  DENIAL_CODES,
  checkAdministratorRemains,
  checkRoleAssignment,
  checkRoleCreation,
  checkRoleMutation,
  checkRolePermissionsChange,
  checkRoleRevocation,
} from './domain/role-grant.policy';
import type {
  GrantDenial,
  GrantableRole,
  NewRole,
  TargetMembership,
  TargetRole,
} from './domain/role-grant.policy';

/** Datos leídos en la misma transacción que revoca. */
export interface RevocationState {
  /** `false` si la asignación ya no existe: no queda nada que revocar. */
  readonly assigned: boolean;
  /** Ligado a esa transacción; ver «Concurrencia» en el README. */
  readonly administrators: ActiveAdministratorRepository;
}

type Attempt = Pick<DeniedAuditEvent, 'action' | 'resourceType' | 'resourceId'>;

/**
 * Aplica las reglas 4, 5 y 6 de 05-rbac en los casos de uso: si deniega, audita
 * el intento y lanza el error del contrato.
 *
 * Los métodos son síncronos a propósito: olvidar un `await` no puede saltarse
 * la comprobación, y un `AuditSink` lento o caído no retiene la respuesta. La
 * excepción es `assertAdministratorRemains`, que tiene que leer.
 *
 * El rol y la membresía se leen siempre del repositorio, nunca del cuerpo de
 * la petición.
 */
@Injectable()
export class RoleGrantAuthorizer {
  private readonly logger = new Logger(RoleGrantAuthorizer.name);

  constructor(
    private readonly catalog: PermissionCatalog,
    private readonly audit: AuditSink,
  ) {}

  assertCanCreateRole(actor: AuthorizationContext, role: NewRole): void {
    this.enforce(actor, checkRoleCreation(actor, role, this.catalog), {
      action: 'role.create',
      resourceType: 'role',
      resourceId: null,
    });
  }

  /** Para `PATCH` y `DELETE`, que no cambian permisos. */
  assertCanMutateRole(
    actor: AuthorizationContext,
    role: TargetRole,
    action: 'role.update' | 'role.delete',
  ): void {
    this.enforce(actor, checkRoleMutation(actor, role), {
      action,
      resourceType: 'role',
      resourceId: role.id,
    });
  }

  /** `role` lleva los permisos vigentes; `next` es el conjunto nuevo completo. */
  assertCanChangePermissions(
    actor: AuthorizationContext,
    role: GrantableRole,
    next: readonly string[],
  ): void {
    this.enforce(
      actor,
      checkRolePermissionsChange(actor, role, next, this.catalog),
      {
        action: 'role.permissions.update',
        resourceType: 'role',
        resourceId: role.id,
      },
    );
  }

  assertCanAssignRole(
    actor: AuthorizationContext,
    role: GrantableRole,
    membership: TargetMembership,
  ): void {
    this.enforce(
      actor,
      checkRoleAssignment(actor, role, membership, this.catalog),
      {
        action: 'role-assignment.create',
        resourceType: 'role-assignment',
        resourceId: `${membership.membershipId}/${role.id}`,
      },
    );
  }

  /** El último administrador lo comprueba `assertAdministratorRemains`. */
  assertCanRevokeRole(
    actor: AuthorizationContext,
    role: TargetRole,
    membership: TargetMembership,
  ): void {
    this.enforce(
      actor,
      checkRoleRevocation(actor, role, membership),
      revocationOf(role, membership),
    );
  }

  /**
   * Última comprobación antes de revocar: el tenant conserva algún
   * administrador activo. No se cuenta si la asignación ya no existe, si el rol
   * no es administrador o si la membresía está restringida a empresas: no
   * contaba como administradora, así que revocar no quita ninguna.
   *
   * Repite antes `assertCanRevokeRole`: aunque el caso de uso la olvide, nunca
   * se cuenta en un tenant ajeno ni se responde 409 fuera del alcance.
   */
  async assertAdministratorRemains(
    actor: AuthorizationContext,
    role: TargetRole & AdministratorCandidate,
    membership: TargetMembership,
    { assigned, administrators }: RevocationState,
  ): Promise<void> {
    this.assertCanRevokeRole(actor, role, membership);
    // `null` ya está descartado: solo se revoca desde un contexto de tenant.
    if (!assigned || !isAdministratorRole(role) || actor.tenantId === null) {
      return;
    }
    // También sin ninguna empresa. Si el alcance falta o es desconocido se
    // cuenta, que es lo más estricto.
    if (membership.companyAccess?.kind === 'restricted') return;
    const remaining = await administrators.countActiveAdministrators(
      actor.tenantId,
      {
        excludingMembershipId: membership.membershipId,
        excludingRoleId: role.id,
      },
    );
    this.enforce(
      actor,
      checkAdministratorRemains(remaining),
      revocationOf(role, membership),
    );
  }

  private enforce(
    actor: AuthorizationContext,
    denial: GrantDenial | undefined,
    attempt: Attempt,
  ): void {
    if (!denial) return;
    const known = isAuthorizationContext(actor);
    this.recordDenial({
      ...attempt,
      actorId: known ? actor.userId : null,
      tenantId: known ? actor.tenantId : null,
      requestId: RequestContext.requestId() ?? null,
      outcome: 'denied',
      reason: denial.reason,
    });
    throw toException(denial);
  }

  /** No espera ni lanza: la denegación no depende de la auditoría. */
  private recordDenial(event: DeniedAuditEvent): void {
    const onFailure = (error: unknown): void => {
      try {
        // Sin el mensaje del error: podría llevar datos del adaptador.
        this.logger.error({
          msg: 'audit sink failed',
          action: event.action,
          reason: event.reason,
          errorName: error instanceof Error ? error.name : typeof error,
        });
      } catch {
        // Sin log disponible, la denegación sigue adelante.
      }
    };
    try {
      this.audit.record(event).catch(onFailure);
    } catch (error) {
      onFailure(error);
    }
  }
}

const revocationOf = (
  role: TargetRole,
  membership: TargetMembership,
): Attempt => ({
  action: 'role-assignment.delete',
  resourceType: 'role-assignment',
  resourceId: `${membership.membershipId}/${role.id}`,
});

function toException({ reason, unknownKeys }: GrantDenial): AppException {
  const code = DENIAL_CODES[reason];
  if (code === 'FORBIDDEN' || code === 'NOT_FOUND') {
    return new AppException(code);
  }
  return rbacException(
    code,
    unknownKeys?.map((key) => ({
      field: 'permissionKeys',
      issue: 'unknown_permission',
      key,
    })),
  );
}
