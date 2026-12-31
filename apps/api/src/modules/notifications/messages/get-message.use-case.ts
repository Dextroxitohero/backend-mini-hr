import { Injectable } from '@nestjs/common';
import { AccessPolicy } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { MessageRepository } from '@app/notifications';
import type { NotificationMessageRecord } from '@app/notifications';
import { tenantOf } from './message-tenant';

/** Un mensaje; 404 si no existe o está fuera del alcance. */
@Injectable()
export class GetMessageUseCase {
  constructor(
    private readonly messages: MessageRepository,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(
    context: AuthorizationContext,
    messageId: string,
  ): Promise<NotificationMessageRecord> {
    const message = await this.messages.findById(tenantOf(context), messageId);
    this.policy.assertCanAccess(context, 'notifications:read', message);
    return message;
  }
}
