import type { AuditAction, AuditResourceType } from './audit-catalog';
import type { AuditChange } from './audit-change';

export const AUDIT_ACTOR_TYPES = Object.freeze([
  'user',
  'platform',
  'system',
] as const);

export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

export interface AuditActor {
  readonly type: AuditActorType;
  /** `null` si no se conoce. */
  readonly id: string | null;
}

/** Lo que indica quien audita. Solo identificadores opacos, nunca valores. */
export interface AuditAttempt {
  readonly actor: AuditActor;
  readonly action: AuditAction;
  readonly resourceType: AuditResourceType;
  /** `null` si no hay recurso, como al denegar una creación. */
  readonly resourceId: string | null;
  /** Tenant del contexto del servidor; `null` en una operación de plataforma. */
  readonly tenantId: string | null;
  /** Empresa afectada. Sin ella, un actor restringido a empresas no lo verá. */
  readonly companyId?: string | null;
  readonly changes?: readonly AuditChange[];
}

/** Intento denegado, con su motivo. */
export interface DeniedOutcome {
  readonly outcome: 'denied';
  /** Motivo interno en `snake_case`, del catálogo del módulo que deniega. */
  readonly reason: string;
}

/** Cambio ya guardado. */
export interface SucceededOutcome {
  readonly outcome: 'succeeded';
  readonly reason?: undefined;
}

export type AuditOutcome = (DeniedOutcome | SucceededOutcome)['outcome'];

export const AUDIT_OUTCOMES = Object.freeze([
  'succeeded',
  'denied',
] as const satisfies readonly AuditOutcome[]);

/** Evento por registrar. El adaptador que lo guarda pone el id y la fecha. */
export type NewAuditEvent = AuditAttempt & {
  /** `X-Request-Id` (contracts/API.md §4). */
  readonly requestId: string | null;
} & (DeniedOutcome | SucceededOutcome);

/** Evento guardado (12-audit, regla 1; contracts/API.md §13.1). */
export type AuditEvent = Required<AuditAttempt> & {
  readonly id: string;
  readonly occurredAt: Date;
  readonly requestId: string | null;
} & (DeniedOutcome | SucceededOutcome);
