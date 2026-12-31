import { Injectable } from '@nestjs/common';
import { AppException } from '@app/common';

/** Lo que la autorización necesita de un rol (contracts/API.md §11.1). */
export interface RoleRecord {
  readonly id: string;
  readonly scope: 'platform' | 'tenant';
  /** `null` solo en roles de plataforma. */
  readonly tenantId: string | null;
  readonly name: string;
  readonly type: 'system' | 'custom';
  readonly active: boolean;
  readonly permissionKeys: readonly string[];
}

/** Rol asignado a una membresía. */
export interface RoleAssignmentRecord {
  readonly membershipId: string;
  readonly roleId: string;
  /** Tenant de la membresía; `null` solo en plataforma. */
  readonly tenantId: string | null;
}

/**
 * Puerto de lectura de roles. Todo método exige el tenant: `null` lee solo los
 * roles de plataforma, nunca los de todos los tenants.
 */
export abstract class RoleReadRepository {
  abstract findByIds(
    tenantId: string | null,
    roleIds: readonly string[],
  ): Promise<readonly RoleRecord[]>;
}

/**
 * Puerto de lectura de asignaciones. Todo método exige el tenant: `null` lee
 * solo las asignaciones de plataforma, nunca las de todos los tenants.
 */
export abstract class RoleAssignmentReadRepository {
  abstract findByMembership(
    tenantId: string | null,
    membershipId: string,
  ): Promise<readonly RoleAssignmentRecord[]>;
}

/**
 * Adaptador de runtime de ambos puertos mientras no haya persistencia
 * (ADR-005): toda lectura responde 503, así que nunca se concede un permiso.
 */
@Injectable()
export class UnavailableRoleRepository
  implements RoleReadRepository, RoleAssignmentReadRepository
{
  findByIds(): Promise<never> {
    return this.unavailable();
  }

  findByMembership(): Promise<never> {
    return this.unavailable();
  }

  private unavailable(): Promise<never> {
    return Promise.reject(new AppException('SERVICE_UNAVAILABLE'));
  }
}
