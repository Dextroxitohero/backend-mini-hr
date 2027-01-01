import { Module } from '@nestjs/common';
import { AuditSink, LogAuditSink } from '@app/audit';
import {
  EmailJobQueue,
  MessageRepository,
  NotificationDeliveryPolicy,
  NotificationPreferenceRepository,
  NotificationSender,
} from '@app/notifications';
import { GetMessageUseCase } from './messages/get-message.use-case';
import { ListMessagesUseCase } from './messages/list-messages.use-case';
import { NotificationMessagesController } from './messages/notification-messages.controller';
import { RetryMessageUseCase } from './messages/retry-message.use-case';
import {
  UnavailableEmailJobQueue,
  UnavailableMessageStore,
} from './messages/unavailable-message-store';
import { GetPreferencesUseCase } from './preferences/get-preferences.use-case';
import { NotificationPreferencesController } from './preferences/notification-preferences.controller';
import { UnavailablePreferenceStore } from './preferences/unavailable-preference-store';
import { UpdatePreferencesUseCase } from './preferences/update-preferences.use-case';

/**
 * 07-notifications en la API: preferencias propias (BE-07-006) y registro de
 * mensajes (BE-07-004). Exige `NOTIFICATIONS_PERMISSIONS` en el catálogo.
 */
@Module({
  controllers: [
    NotificationPreferencesController,
    NotificationMessagesController,
  ],
  providers: [
    GetPreferencesUseCase,
    UpdatePreferencesUseCase,
    ListMessagesUseCase,
    GetMessageUseCase,
    RetryMessageUseCase,
    // Sin persistencia hasta ADR-009: 503.
    {
      provide: NotificationPreferenceRepository,
      useClass: UnavailablePreferenceStore,
    },
    { provide: MessageRepository, useClass: UnavailableMessageStore },
    { provide: EmailJobQueue, useClass: UnavailableEmailJobQueue },
    // Solo log hasta que haya persistencia (ADR-009).
    { provide: AuditSink, useClass: LogAuditSink },
    {
      provide: NotificationSender,
      useFactory: (
        messages: MessageRepository,
        queue: EmailJobQueue,
        preferences: NotificationPreferenceRepository,
      ) =>
        new NotificationSender(
          messages,
          queue,
          new NotificationDeliveryPolicy(preferences),
        ),
      inject: [
        MessageRepository,
        EmailJobQueue,
        NotificationPreferenceRepository,
      ],
    },
  ],
  // `NotificationSender`, para los módulos que envían correos (06-invitations,
  // 02-auth); `MessageRepository`, solo para `EmailWebhookModule`.
  exports: [NotificationSender, MessageRepository],
})
export class NotificationsModule {}
