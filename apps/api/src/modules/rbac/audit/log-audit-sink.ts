import { Injectable, Logger } from '@nestjs/common';
import { AuditSink } from './audit-sink';
import type { AuditEvent } from './audit-sink';

/**
 * Adaptador de runtime mientras no exista 12-audit: una línea en el log
 * estructurado. Copia los campos uno a uno para que no salga ningún otro.
 */
@Injectable()
export class LogAuditSink extends AuditSink {
  private readonly logger = new Logger('Audit');

  record(event: AuditEvent): Promise<void> {
    this.logger.warn({
      msg: 'audit event',
      actorId: event.actorId,
      action: event.action,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      tenantId: event.tenantId,
      requestId: event.requestId,
      outcome: event.outcome,
      reason: event.reason,
    });
    return Promise.resolve();
  }
}
