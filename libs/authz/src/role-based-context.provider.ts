import { Injectable } from '@nestjs/common';
import { AuthorizationIdentityProvider } from './authorization-context';
import type {
  AuthorizationContext,
  AuthorizationContextProvider,
} from './authorization-context';
import { PermissionCatalog } from './permission-catalog';
import {
  assertAuthorizationIdentity,
  resolveEffectivePermissions,
} from './resolve-effective-permissions';
import {
  RoleAssignmentReadRepository,
  RoleReadRepository,
} from './role-read.repositories';

/**
 * Contexto de runtime: toma la identidad de la sesión y calcula los permisos
 * con los roles leídos de los puertos. Sin sesión devuelve `null` (401); si no
 * se pueden leer los roles, propaga el error y no hay contexto.
 */
@Injectable()
export class RoleBasedAuthorizationContextProvider implements AuthorizationContextProvider {
  constructor(
    private readonly identities: AuthorizationIdentityProvider,
    private readonly assignments: RoleAssignmentReadRepository,
    private readonly roles: RoleReadRepository,
    private readonly catalog: PermissionCatalog,
  ) {}

  async getContext(request: unknown): Promise<AuthorizationContext | null> {
    const identity = await this.identities.getIdentity(request);
    if (!identity) return null;
    // Antes de leer: una identidad de tenant sin tenant leería los de plataforma.
    assertAuthorizationIdentity(identity);

    const { tenantId, membershipId } = identity;
    const assignments = await this.assignments.findByMembership(
      tenantId,
      membershipId,
    );
    const roles = await this.roles.findByIds(tenantId, [
      ...new Set(assignments.map(({ roleId }) => roleId)),
    ]);
    return resolveEffectivePermissions(
      identity,
      roles,
      assignments,
      this.catalog,
    );
  }
}
