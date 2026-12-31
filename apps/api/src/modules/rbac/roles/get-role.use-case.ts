import { Injectable } from '@nestjs/common';
import { assertSameTenant } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { RoleRepository } from './role.repository';
import type { RoleDetail } from './role.repository';

/** Un rol con sus permisos; 404 si no existe o es de otro tenant. */
@Injectable()
export class GetRoleUseCase {
  constructor(private readonly roles: RoleRepository) {}

  async execute(
    context: AuthorizationContext,
    roleId: string,
  ): Promise<RoleDetail> {
    const role = await this.roles.findById(context.tenantId, roleId);
    assertSameTenant(context, role);
    return role;
  }
}
