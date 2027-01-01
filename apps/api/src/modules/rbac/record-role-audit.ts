import { recordAudit } from '@app/audit';
import type { AuditAttempt, AuditSink } from '@app/audit';
import { isAuthorizationContext } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import type { DenialReason } from './domain/role-grant.policy';

export type RoleAuditAttempt = Pick<
  AuditAttempt,
  'action' | 'resourceType' | 'resourceId'
>;

/**
 * `recordAudit` con el usuario y el tenant del contexto. Si el contexto no es
 * válido, no le atribuye el intento a nadie.
 */
export function recordRoleAudit(
  sink: AuditSink,
  context: AuthorizationContext,
  { action, resourceType, resourceId }: RoleAuditAttempt,
  reason?: DenialReason,
): void {
  const known = isAuthorizationContext(context);
  recordAudit(
    sink,
    {
      actor: { type: 'user', id: known ? context.userId : null },
      action,
      resourceType,
      resourceId,
      tenantId: known ? context.tenantId : null,
    },
    reason,
  );
}
