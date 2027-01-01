import { Logger } from '@nestjs/common';
import { recordAudit } from '@app/audit';
import type { AuditAttempt, AuditSink } from '@app/audit';
import { isAuthorizationContext } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { RequestContext, isValidRequestId } from '@app/common';
import type { DenialReason } from './domain/role-grant.policy';

export type RoleAuditAttempt = Pick<
  AuditAttempt,
  'action' | 'resourceType' | 'resourceId'
>;

const logger = new Logger('AuditSink');

/**
 * `recordAudit` con el usuario y el tenant del contexto.
 *
 * Con un contexto inválido no hay evento: no se sabe de qué tenant es, y
 * `tenantId = null` significaría «operación de plataforma». Queda un aviso en
 * el log, sin ningún dato del contexto ni del recurso.
 */
export function recordRoleAudit(
  sink: AuditSink,
  context: AuthorizationContext,
  { action, resourceType, resourceId }: RoleAuditAttempt,
  reason?: DenialReason,
): void {
  if (!isAuthorizationContext(context)) {
    warnRejected(action, reason);
    return;
  }
  recordAudit(
    sink,
    {
      actor: { type: 'user', id: context.userId },
      action,
      resourceType,
      resourceId,
      tenantId: context.tenantId,
    },
    reason,
  );
}

function warnRejected(
  action: RoleAuditAttempt['action'],
  reason: DenialReason | undefined,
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
