import { Logger } from '@nestjs/common';
import { isAuthorizationContext } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { RequestContext } from '@app/common';
import type { AuditEvent, AuditSink } from './audit-sink';

export type AuditAttempt = Pick<
  AuditEvent,
  'action' | 'resourceType' | 'resourceId'
>;

const logger = new Logger('AuditSink');

/**
 * Registra una operación, con el `reason` de la denegación o sin él si se
 * completó. No espera ni lanza: ni la denegación ni un cambio ya guardado
 * dependen de la auditoría.
 */
export function recordAudit(
  sink: AuditSink,
  actor: AuthorizationContext,
  { action, resourceType, resourceId }: AuditAttempt,
  reason?: AuditEvent['reason'],
): void {
  const onFailure = (error: unknown): void => {
    try {
      // Sin el mensaje del error: podría llevar datos del adaptador.
      logger.error({
        msg: 'audit sink failed',
        action,
        ...(reason && { reason }),
        errorName: error instanceof Error ? error.name : typeof error,
      });
    } catch {
      // Sin log disponible, la operación sigue adelante.
    }
  };
  const known = isAuthorizationContext(actor);
  const base = {
    action,
    resourceType,
    resourceId,
    actorId: known ? actor.userId : null,
    tenantId: known ? actor.tenantId : null,
    requestId: RequestContext.requestId() ?? null,
  };
  try {
    sink
      .record(
        reason
          ? { ...base, outcome: 'denied', reason }
          : { ...base, outcome: 'succeeded' },
      )
      .catch(onFailure);
  } catch (error) {
    onFailure(error);
  }
}
