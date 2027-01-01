import { Injectable } from '@nestjs/common';
import { AuditSink } from '@app/audit';
import { AccessPolicy } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { MessageRepository, NotificationSender } from '@app/notifications';
import type { NotificationMessageRecord } from '@app/notifications';
import { recordContextAudit } from '../../rbac';
import { tenantOf } from './message-tenant';

/**
 * Reintenta un mensaje y lo audita: 404 fuera del alcance, 409 si no es
 * reintentable. Sin el permiso, el 403 lo da y lo audita el guard de la ruta.
 */
@Injectable()
export class RetryMessageUseCase {
  constructor(
    private readonly messages: MessageRepository,
    private readonly policy: AccessPolicy,
    private readonly sender: NotificationSender,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    context: AuthorizationContext,
    messageId: string,
  ): Promise<NotificationMessageRecord> {
    const message = await this.messages.findById(tenantOf(context), messageId);
    try {
      this.policy.assertCanAccess(context, 'notifications:retry', message);
    } catch (error) {
      // Uno que el repositorio no encuentra puede no existir: no se audita.
      if (message) {
        this.record(context, message, scopeDenialOf(context, message, error));
      }
      throw error;
    }

    let requeued: NotificationMessageRecord;
    try {
      requeued = await this.sender.retry(message);
    } catch (error) {
      // Un 503 no es una denegación: falló la cola.
      if (hasCode(error, 'CONFLICT')) {
        this.record(context, message, 'not_retryable');
      }
      throw error;
    }
    this.record(context, message);
    return requeued;
  }

  private record(
    context: AuthorizationContext,
    { id, tenantId, companyId }: NotificationMessageRecord,
    reason?: RetryDenialReason,
  ): void {
    recordContextAudit(
      this.audit,
      context,
      {
        action: 'notification-message.retry',
        resourceType: 'notification-message',
        resourceId: id,
        // La empresa de otro tenant no sale en el evento de este.
        companyId: tenantId === context.tenantId ? companyId : null,
      },
      reason,
    );
  }
}

type RetryDenialReason =
  'permission_missing' | 'out_of_scope' | 'company_not_held' | 'not_retryable';

const hasCode = (error: unknown, code: AppException['code']): boolean =>
  error instanceof AppException && error.code === code;

function scopeDenialOf(
  context: AuthorizationContext,
  message: NotificationMessageRecord,
  error: unknown,
): RetryDenialReason {
  if (hasCode(error, 'FORBIDDEN')) return 'permission_missing';
  return message.tenantId === context.tenantId
    ? 'company_not_held'
    : 'out_of_scope';
}
