import { Injectable } from '@nestjs/common';
import { AuditRepository, AuditSink, recordAudit } from '@app/audit';
import type { AuditEvent } from '@app/audit';
import { AccessPolicy } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import type { ExportAuditInput } from './audit-input';
import { auditScopeOf } from './audit-scope';
import { EXPORT_AUDIT, permissionIn } from './audit.permissions';

export const MAX_EXPORT_ROWS = 10_000;

/**
 * Todos los eventos que cumplen los filtros, hasta 10 000, y deja constancia de
 * la exportación (12-audit, regla 7).
 */
@Injectable()
export class ExportAuditEventsUseCase {
  constructor(
    private readonly events: AuditRepository,
    private readonly policy: AccessPolicy,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    context: AuthorizationContext,
    { criteria, sort, usedFilters }: ExportAuditInput,
  ): Promise<readonly AuditEvent[]> {
    // Uno de más, para saber si se pasa del límite.
    const found = await this.events.search(auditScopeOf(context), {
      ...criteria,
      descending: sort === '-occurredAt',
      limit: MAX_EXPORT_ROWS + 1,
    });
    // Segunda barrera: un solo evento ajeno anula la exportación entera.
    const permission = permissionIn(context, EXPORT_AUDIT);
    for (const event of found) {
      this.policy.assertCanAccess(context, permission, event);
    }
    if (found.length > MAX_EXPORT_ROWS) throw tooLarge();

    // Antes de entregar nada. Solo los nombres de los filtros, sin sus valores
    // ni el número de filas.
    recordAudit(this.audit, {
      actor: {
        type: context.tenantId === null ? 'platform' : 'user',
        id: context.userId,
      },
      action: 'audit-export.create',
      resourceType: 'audit-export',
      resourceId: null,
      tenantId: context.tenantId,
      changes: usedFilters.map((field) => ({ field, change: 'set' })),
    });
    return found;
  }
}

const tooLarge = () =>
  new AppException('AUDIT_EXPORT_TOO_LARGE', {
    status: 422,
    message:
      'La exportación supera el máximo de filas. Acota los filtros e inténtalo de nuevo.',
    details: [{ field: 'query', issue: 'too_long', limit: MAX_EXPORT_ROWS }],
  });
