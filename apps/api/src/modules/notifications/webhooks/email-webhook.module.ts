import { Inject, Logger, Module } from '@nestjs/common';
import type { DynamicModule, OnModuleInit } from '@nestjs/common';
import {
  ProcessedEventStore,
  ProviderMessageLocator,
  WebhookSignatureVerifier,
} from '@app/notifications';
import { NotificationsModule } from '../notifications.module';
import {
  EMAIL_WEBHOOK_VERIFIER,
  EmailWebhookController,
} from './email-webhook.controller';
import { HandleEmailEventUseCase } from './handle-email-event.use-case';
import {
  DiscardingProcessedEventStore,
  EmptyProviderMessageLocator,
} from './unsaved-webhook-stores';
import { WebhookRejectionLog } from './webhook-rejection-log';

export interface EmailWebhookModuleOptions {
  /** `EMAIL_WEBHOOK_SECRET`. Sin él, la ruta responde 503. */
  readonly secret: string | undefined;
}

/** Avisos de entrega del proveedor de correo (BE-07-005). */
@Module({})
export class EmailWebhookModule implements OnModuleInit {
  constructor(
    @Inject(EMAIL_WEBHOOK_VERIFIER)
    private readonly verifier: WebhookSignatureVerifier | null,
  ) {}

  static forRoot({ secret }: EmailWebhookModuleOptions): DynamicModule {
    return {
      module: EmailWebhookModule,
      imports: [NotificationsModule],
      controllers: [EmailWebhookController],
      providers: [
        {
          provide: EMAIL_WEBHOOK_VERIFIER,
          useValue: secret ? new WebhookSignatureVerifier(secret) : null,
        },
        HandleEmailEventUseCase,
        {
          provide: WebhookRejectionLog,
          useFactory: () => new WebhookRejectionLog(),
        },
        // Sin persistencia hasta ADR-009: no guardan nada.
        {
          provide: ProviderMessageLocator,
          useClass: EmptyProviderMessageLocator,
        },
        {
          provide: ProcessedEventStore,
          useClass: DiscardingProcessedEventStore,
        },
      ],
    };
  }

  onModuleInit(): void {
    if (this.verifier) return;
    new Logger(EmailWebhookModule.name).warn(
      'Sin EMAIL_WEBHOOK_SECRET: POST /webhooks/email-provider responde 503',
    );
  }
}
