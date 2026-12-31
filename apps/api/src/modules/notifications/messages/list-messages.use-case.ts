import { Injectable } from '@nestjs/common';
import { AccessPolicy } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { MessageRepository } from '@app/notifications';
import type { NotificationMessageRecord } from '@app/notifications';
import { encodeMessageCursor } from './message-input';
import type { ListMessagesInput } from './message-input';
import { tenantOf } from './message-tenant';

export interface MessagePage {
  readonly items: readonly NotificationMessageRecord[];
  /** `null` si no hay más páginas. */
  readonly nextCursor: string | null;
}

/** Mensajes del tenant activo que alcanza quien consulta. */
@Injectable()
export class ListMessagesUseCase {
  constructor(
    private readonly messages: MessageRepository,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(
    context: AuthorizationContext,
    { limit, sort, ...filters }: ListMessagesInput,
  ): Promise<MessagePage> {
    const { companyAccess } = context;
    // Uno de más, para saber si hay otra página.
    const found = await this.messages.list(tenantOf(context), {
      ...filters,
      descending: sort === '-createdAt',
      limit: limit + 1,
      ...(companyAccess.kind === 'restricted' && {
        companyIds: companyAccess.companyIds,
      }),
    });
    // Segunda barrera: un solo mensaje ajeno anula la respuesta entera.
    for (const message of found) {
      this.policy.assertCanAccess(context, 'notifications:read', message);
    }

    const items = found.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        last && found.length > limit ? encodeMessageCursor(sort, last) : null,
    };
  }
}
