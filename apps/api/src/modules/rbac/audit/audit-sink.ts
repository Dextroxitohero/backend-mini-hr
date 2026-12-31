import type { DenialReason } from '../domain/role-grant.policy';

export type AuditAction =
  | 'role.create'
  | 'role.update'
  | 'role.delete'
  | 'role.permissions.update'
  | 'role-assignment.create'
  | 'role-assignment.delete';

/**
 * Operación sobre roles (05-rbac, regla 9). Solo lleva identificadores opacos:
 * ni claves de permiso, ni nombres, ni datos del cuerpo.
 */
interface AuditEventBase {
  /** `null` solo si el contexto recibido no era válido. */
  readonly actorId: string | null;
  readonly action: AuditAction;
  readonly resourceType: 'role' | 'role-assignment';
  /** `null` si se deniega crear; en una asignación, `<membershipId>/<roleId>`. */
  readonly resourceId: string | null;
  /** Tenant del actor, no el del recurso; `null` en plataforma. */
  readonly tenantId: string | null;
  readonly requestId: string | null;
}

/** Intento denegado, con su motivo. */
export interface DeniedAuditEvent extends AuditEventBase {
  readonly outcome: 'denied';
  readonly reason: DenialReason;
}

/** Cambio ya guardado. */
export interface SucceededAuditEvent extends AuditEventBase {
  readonly outcome: 'succeeded';
  readonly reason?: undefined;
}

export type AuditEvent = DeniedAuditEvent | SucceededAuditEvent;

/**
 * Puerto de auditoría hasta que exista 12-audit. El adaptador pone la fecha y
 * el id del evento. Puede fallar: se usa a través de `recordAudit`.
 */
export abstract class AuditSink {
  abstract record(event: AuditEvent): Promise<void>;
}
