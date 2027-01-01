import {
  Controller,
  Header,
  Headers,
  HttpCode,
  Inject,
  Post,
  Req,
  UseFilters,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '@app/authz';
import { AppException } from '@app/common';
import type { WebhookSignatureVerifier } from '@app/notifications';
import type { Request } from 'express';
import { EmailWebhookErrorFilter } from './email-webhook.filter';
import { HandleEmailEventUseCase } from './handle-email-event.use-case';
import { EMAIL_WEBHOOK_ROUTE } from './raw-body';
import { WebhookRejectionLog } from './webhook-rejection-log';

/** Token del verificador; `null` si no hay `EMAIL_WEBHOOK_SECRET`. */
export const EMAIL_WEBHOOK_VERIFIER = Symbol('EMAIL_WEBHOOK_VERIFIER');

/**
 * `POST /webhooks/email-provider` (contracts/API.md §12.2). Es la única ruta
 * pública que no es operativa: no hay sesión y la autentica la firma, que se
 * comprueba antes de interpretar el cuerpo.
 */
@ApiExcludeController()
@Controller(EMAIL_WEBHOOK_ROUTE)
@UseFilters(EmailWebhookErrorFilter)
export class EmailWebhookController {
  constructor(
    @Inject(EMAIL_WEBHOOK_VERIFIER)
    private readonly verifier: WebhookSignatureVerifier | null,
    private readonly handleEvent: HandleEmailEventUseCase,
    private readonly rejections: WebhookRejectionLog,
  ) {}

  @Post()
  @Public()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async receive(
    @Req() request: Request,
    @Headers('svix-id') id?: string,
    @Headers('svix-timestamp') timestamp?: string,
    @Headers('svix-signature') signature?: string,
  ): Promise<void> {
    // 503 y no 401: el proveedor reintenta, y el aviso llega cuando haya secreto.
    if (!this.verifier) {
      this.rejections.record('no_secret');
      throw new AppException('SERVICE_UNAVAILABLE');
    }

    const body: unknown = request.body;
    const verified = Buffer.isBuffer(body)
      ? this.verifier.verify({ id, timestamp, signature, body })
      : ({ result: 'missing' } as const);
    if (verified.result !== 'valid') {
      this.rejections.record(`signature_${verified.result}`);
      throw new AppException('UNAUTHENTICATED');
    }
    await this.handleEvent.execute(verified.eventId, body as Buffer);
  }
}
