import { Injectable } from '@nestjs/common';
import { assertSameTenant } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { encodeRoleCursor, toOrder } from './role-cursor';
import type { ListRolesInput } from './role-input';
import { RoleRepository } from './role.repository';
import type { RoleSummary } from './role.repository';

export interface RolePage {
  readonly items: readonly RoleSummary[];
  /** `null` si no hay más páginas. */
  readonly nextCursor: string | null;
}

/** Roles del tenant activo o, en plataforma, los de plataforma. */
@Injectable()
export class ListRolesUseCase {
  constructor(private readonly roles: RoleRepository) {}

  async execute(
    context: AuthorizationContext,
    { limit, sort, type, after }: ListRolesInput,
  ): Promise<RolePage> {
    // Uno de más, para saber si hay otra página.
    const found = await this.roles.list(context.tenantId, {
      ...toOrder(sort),
      type,
      after,
      limit: limit + 1,
    });
    // Segunda barrera: un solo rol ajeno anula la respuesta entera.
    for (const role of found) assertSameTenant(context, role);

    const items = found.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        last && found.length > limit ? encodeRoleCursor(sort, last) : null,
    };
  }
}
