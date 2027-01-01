import { Logger } from '@nestjs/common';
import { recordAudit } from '@app/audit';
import type { AuditAttempt, AuditSink } from '@app/audit';
import { isAuthorizationContext } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { RequestContext, isValidRequestId } from '@app/common';

/** El actor y el tenant salen del contexto: quien audita no los indica. */
export type ContextAuditAttempt = Omit<AuditAttempt, 'actor' | 'tenantId'>;

const logger = new Logger('AuditSink');

/**
 * `recordAudit` con el usuario y el tenant del contexto. Un contexto de
 * plataforma se registra con `actor.type = 'platform'` (`actor_plataforma_id`).
 *
 * Con un contexto inválido no hay evento: no se sabe de qué tenant es, y
 * `tenantId = null` significaría «operación de plataforma». Queda un aviso en
 * el log, sin ningún dato del contexto ni del recurso.
 */
export function recordContextAudit(
  sink: AuditSink,
  context: AuthorizationContext,
  attempt: ContextAuditAttempt,
  reason?: string,
): void {
  if (!isAuthorizationContext(context)) {
    warnRejected(attempt.action, reason);
    return;
  }
  recordAudit(
    sink,
    {
      ...attempt,
      actor: {
        type: context.scope === 'platform' ? 'platform' : 'user',
        id: context.userId,
      },
      tenantId: context.tenantId,
    },
    reason,
  );
}

function warnRejected(
  action: ContextAuditAttempt['action'],
  reason: string | undefined,
): void {
  const requestId = RequestContext.requestId();
  try {
    logger.warn({
      msg: 'audit event rejected',
      action,
      ...(reason && { reason }),
      requestId: isValidRequestId(requestId) ? requestId : null,
    });
  } catch {
    // Sin log disponible, la operación sigue adelante.
  }
}
