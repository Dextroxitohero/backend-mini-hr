import { Injectable, Logger } from '@nestjs/common';
import type { NewAuditEvent } from './audit-event';
import { AuditSink } from './audit-sink';

/**
 * Adaptador de runtime mientras no haya persistencia (ADR-009): una línea en el
 * log estructurado, que pone la fecha. Copia los campos uno a uno para que no
 * salga ningún otro; `companyId` y `changes` solo aparecen si se indicaron.
 */
@Injectable()
export class LogAuditSink extends AuditSink {
  private readonly logger = new Logger('Audit');

  record(event: NewAuditEvent): Promise<void> {
    const entry = {
      msg: 'audit event',
      actorType: event.actor.type,
      actorId: event.actor.id,
      action: event.action,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      tenantId: event.tenantId,
      companyId: event.companyId,
      requestId: event.requestId,
      outcome: event.outcome,
      reason: event.reason,
      changes: event.changes?.map(({ field, change }) => ({ field, change })),
    };
    if (event.outcome === 'denied') this.logger.warn(entry);
    else this.logger.log(entry);
    return Promise.resolve();
  }
}
