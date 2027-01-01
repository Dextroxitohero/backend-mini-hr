import type { NewAuditEvent } from './audit-event';

/**
 * Puerto de escritura de auditoría. Puede fallar: se usa siempre a través de
 * `recordAudit`, que además valida el evento.
 */
export abstract class AuditSink {
  abstract record(event: NewAuditEvent): Promise<void>;
}
