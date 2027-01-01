import type { AuditSink } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';
import type { DenialReason } from './domain/role-grant.policy';
import { recordContextAudit } from './record-context-audit';
import type { ContextAuditAttempt } from './record-context-audit';

/** Los roles y sus asignaciones son de todo el tenant: no llevan empresa. */
export type RoleAuditAttempt = Omit<ContextAuditAttempt, 'companyId'>;

/** `recordContextAudit` con los motivos de denegación de 05-rbac. */
export const recordRoleAudit: (
  sink: AuditSink,
  context: AuthorizationContext,
  attempt: RoleAuditAttempt,
  reason?: DenialReason,
) => void = recordContextAudit;
