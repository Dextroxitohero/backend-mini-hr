import { DynamicModule, Module } from '@nestjs/common';
import { EmailConfig, resolveEmailSettings } from '@app/config';
import {
  EmailSender,
  NullEmailSender,
  ResendEmailSender,
} from '@app/notifications';

/**
 * Provee `EmailSender` con el adaptador que indica la configuración. En
 * `production` sin clave o remitente, `register` lanza y el Worker no arranca.
 */
@Module({})
export class NotificationsModule {
  static register(config: EmailConfig): DynamicModule {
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
      providers: [{ provide: EmailSender, useValue: sender }],
      exports: [EmailSender],
    };
  }
}
