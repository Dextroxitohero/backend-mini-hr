import type { IncomingMessage } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';

/** Ruta del webhook, fuera de `/api/v1` (contracts/API.md §9). */
export const EMAIL_WEBHOOK_ROUTE = 'webhooks/email-provider';

/**
 * Un aviso de nuestros correos, con un solo destinatario, ocupa 1 o 2 KiB. Uno
 * mayor responde 413 antes de comprobar la firma.
 */
export const EMAIL_WEBHOOK_MAX_BYTES = 64 * 1024;

/**
 * Deja en `req.body` los bytes recibidos, en un `Buffer`, solo en la ruta del
 * webhook. Como el cuerpo ya está leído, el parser JSON de Nest no lo toca. No
 * descomprime: la firma cubre los bytes tal como llegan.
 */
export function useEmailWebhookRawBody(app: NestExpressApplication): void {
  app.useBodyParser('raw', {
    type: isEmailWebhook,
    limit: EMAIL_WEBHOOK_MAX_BYTES,
    inflate: false,
  });
}

/**
 * Como casa Express la ruta: sin distinguir mayúsculas y con una barra final
 * opcional. Si no coincidieran, el controller no recibiría un `Buffer`: 401.
 */
function isEmailWebhook(req: IncomingMessage): boolean {
  const path = (req.url ?? '').split('?')[0].toLowerCase().replace(/\/$/, '');
  return path === `/${EMAIL_WEBHOOK_ROUTE}`;
}
