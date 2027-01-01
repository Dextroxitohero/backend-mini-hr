// Evento de auditoría común (12-audit, BE-12-001). El adaptador en memoria
// (`testing/`) no se exporta: es solo para Jest.
export {
  AUDIT_ACTIONS,
  AUDIT_RESOURCE_TYPES,
  isAuditAction,
  isAuditResourceType,
} from './audit-catalog';
export type { AuditAction, AuditResourceType } from './audit-catalog';
export {
  AUDIT_CHANGE_KINDS,
  MAX_AUDIT_CHANGES,
  MAX_AUDIT_FIELD_LENGTH,
} from './audit-change';
export type { AuditChange, AuditChangeKind } from './audit-change';
export { AUDIT_ACTOR_TYPES, AUDIT_OUTCOMES } from './audit-event';
export type {
  AuditActor,
  AuditActorType,
  AuditAttempt,
  AuditEvent,
  AuditOutcome,
  DeniedOutcome,
  NewAuditEvent,
  SucceededOutcome,
} from './audit-event';
export { isAuditId, isAuditResourceId } from './audit-id';
export { AuditRepository } from './audit.repository';
export type {
  AuditPosition,
  AuditScope,
  AuditSearchQuery,
} from './audit.repository';
export { AuditSink } from './audit-sink';
export { LogAuditSink } from './log-audit-sink';
export { recordAudit } from './record-audit';
