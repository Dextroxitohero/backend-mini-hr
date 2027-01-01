import { Injectable } from '@nestjs/common';
import { AuditRepository } from '@app/audit';
import type { AuditEvent } from '@app/audit';
import { AccessPolicy } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { encodeAuditCursor } from './audit-input';
import type { SearchAuditInput } from './audit-input';
import { auditScopeOf } from './audit-scope';
import { READ_AUDIT, permissionIn } from './audit.permissions';

export interface AuditPage {
  readonly items: readonly AuditEvent[];
  /** `null` si no hay más páginas. */
  readonly nextCursor: string | null;
}

/** Eventos del ámbito activo que alcanza quien consulta. */
@Injectable()
export class SearchAuditEventsUseCase {
  constructor(
    private readonly events: AuditRepository,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(
    context: AuthorizationContext,
    { criteria, sort, limit, after }: SearchAuditInput,
  ): Promise<AuditPage> {
    // Uno de más, para saber si hay otra página.
    const found = await this.events.search(auditScopeOf(context), {
      ...criteria,
      descending: sort === '-occurredAt',
      limit: limit + 1,
      after,
    });
    // Segunda barrera: un solo evento ajeno anula la respuesta entera.
    const permission = permissionIn(context, READ_AUDIT);
    for (const event of found) {
      this.policy.assertCanAccess(context, permission, event);
    }

    const items = found.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        last && found.length > limit
          ? encodeAuditCursor(sort, criteria.to, last)
          : null,
    };
  }
}
