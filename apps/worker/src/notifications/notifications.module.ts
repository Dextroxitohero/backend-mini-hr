import { DynamicModule, Module } from '@nestjs/common';
import { resolveEmailSettings } from '@app/config';
import type { EmailConfig, EmailQueueConfig } from '@app/config';
import {
  CodeTemplateRenderer,
  EMAIL_QUEUE,
  EmailSender,
  EmailTemplateRenderer,
  MessageStatusWriter,
  NullEmailSender,
  ResendEmailSender,
  emailJobOptions,
} from '@app/notifications';
import { QueueModule } from '@app/queue';
import { DiscardingMessageStatusWriter } from './discarding-message-status.writer';
import { EMAIL_DLQ_RETENTION_MS, EmailProcessor } from './email.processor';
import { EmailSecretsSweeper } from './email-secrets.sweeper';
import { EmailWorkerHeartbeat } from './email-worker.heartbeat';

/**
 * Cola `email` con su processor, el repaso de secretos y la señal de vida, y
 * `EmailSender` con el adaptador que indica la configuración. En `production`
 * sin clave o remitente, `register` lanza y el Worker no arranca.
 */
@Module({})
export class NotificationsModule {
  static register(config: EmailConfig & EmailQueueConfig): DynamicModule {
    const settings = resolveEmailSettings(config);
    const sender: EmailSender =
      settings.provider === 'resend'
        ? new ResendEmailSender({
            apiKey: settings.apiKey,
            from: settings.from,
            fetch: (url, init) => fetch(url, init),
          })
        : new NullEmailSender();
    return {
      module: NotificationsModule,
      imports: [
        QueueModule.registerQueue({
          name: EMAIL_QUEUE,
          jobOptions: emailJobOptions({
            attempts: config.EMAIL_QUEUE_ATTEMPTS,
            backoffMs: config.EMAIL_QUEUE_BACKOFF_MS,
          }),
        }),
      ],
      providers: [
        { provide: EmailSender, useValue: sender },
        { provide: EmailTemplateRenderer, useClass: CodeTemplateRenderer },
        // Sin persistencia hasta ADR-009: no guarda el estado.
        {
          provide: MessageStatusWriter,
          useClass: DiscardingMessageStatusWriter,
        },
        {
          provide: EMAIL_DLQ_RETENTION_MS,
          useValue: config.EMAIL_DLQ_RETENTION_DAYS * 86_400_000,
        },
        EmailProcessor,
        EmailSecretsSweeper,
        EmailWorkerHeartbeat,
      ],
      exports: [EmailSender],
    };
  }
}
