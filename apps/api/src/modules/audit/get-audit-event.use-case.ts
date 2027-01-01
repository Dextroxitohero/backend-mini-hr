import { Injectable } from '@nestjs/common';
import { AuditRepository } from '@app/audit';
import type { AuditEvent } from '@app/audit';
import { AccessPolicy } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { auditScopeOf } from './audit-scope';
import { READ_AUDIT, permissionIn } from './audit.permissions';

/** Un evento; 404 si no existe o está fuera del ámbito. */
@Injectable()
export class GetAuditEventUseCase {
  constructor(
    private readonly events: AuditRepository,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(
    context: AuthorizationContext,
    eventId: string,
  ): Promise<AuditEvent> {
    const event = await this.events.findById(auditScopeOf(context), eventId);
    this.policy.assertCanAccess(
      context,
      permissionIn(context, READ_AUDIT),
      event,
    );
    return event;
  }
}
