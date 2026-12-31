import type { DenialReason } from '../domain/role-grant.policy';

export type AuditAction =
  | 'role.create'
  | 'role.update'
  | 'role.delete'
  | 'role.permissions.update'
  | 'role-assignment.create'
  | 'role-assignment.delete';

/**
 * Intento denegado (05-rbac, regla 9). Solo lleva identificadores opacos y el
 * motivo: ni claves de permiso, ni nombres, ni datos del cuerpo.
 */
export interface DeniedAuditEvent {
  /** `null` solo si el contexto recibido no era válido. */
  readonly actorId: string | null;
  readonly action: AuditAction;
  readonly resourceType: 'role' | 'role-assignment';
  /** `null` al crear; en una asignación, `<membershipId>/<roleId>`. */
  readonly resourceId: string | null;
  /** Tenant del actor, no el del recurso; `null` en plataforma. */
  readonly tenantId: string | null;
  readonly requestId: string | null;
  readonly outcome: 'denied';
  readonly reason: DenialReason;
}

export type AuditEvent = DeniedAuditEvent;

/**
 * Puerto de auditoría hasta que exista 12-audit. El adaptador pone la fecha y
 * el id del evento. Puede fallar: quien lo usa para una denegación la mantiene.
 */
export abstract class AuditSink {
  abstract record(event: AuditEvent): Promise<void>;
}
