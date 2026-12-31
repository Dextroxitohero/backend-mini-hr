import { Injectable } from '@nestjs/common';
import { AccessPolicy } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { MessageRepository, NotificationSender } from '@app/notifications';
import type { NotificationMessageRecord } from '@app/notifications';
import { tenantOf } from './message-tenant';

/** Reintenta un mensaje: 404 fuera del alcance, 409 si no es reintentable. */
@Injectable()
export class RetryMessageUseCase {
  constructor(
    private readonly messages: MessageRepository,
    private readonly policy: AccessPolicy,
    private readonly sender: NotificationSender,
  ) {}

  async execute(
    context: AuthorizationContext,
    messageId: string,
  ): Promise<NotificationMessageRecord> {
    const message = await this.messages.findById(tenantOf(context), messageId);
    this.policy.assertCanAccess(context, 'notifications:retry', message);
    return this.sender.retry(message);
  }
}
