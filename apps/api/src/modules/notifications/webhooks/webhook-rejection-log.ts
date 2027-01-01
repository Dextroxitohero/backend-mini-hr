import { Logger } from '@nestjs/common';

/** Cada motivo de rechazo se registra como mucho una vez en este plazo. */
export const REJECTION_LOG_INTERVAL_MS = 60_000;

export type WebhookRejection =
  | 'no_secret'
  | 'signature_missing'
  | 'signature_expired'
  | 'signature_mismatch';

/**
 * Log muestreado de los avisos rechazados: cualquiera puede llamar a la ruta, y
 * una línea por petición le dejaría llenar el log. El primer rechazo de cada
 * motivo se registra al momento; los siguientes se cuentan y salen en `omitted`
 * con el primero que llegue pasado el plazo.
 */
export class WebhookRejectionLog {
  private readonly logger = new Logger(WebhookRejectionLog.name);
  private readonly seen = new Map<
    WebhookRejection,
    { until: number; omitted: number }
  >();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Sin ningún dato de la petición: no está verificada. */
  record(result: WebhookRejection): void {
    const now = this.now();
    const last = this.seen.get(result);
    if (last && now < last.until) {
      last.omitted += 1;
      return;
    }
    this.seen.set(result, {
      until: now + REJECTION_LOG_INTERVAL_MS,
      omitted: 0,
    });
    this.logger.warn({
      msg: 'Aviso de correo rechazado',
      result,
      omitted: last?.omitted ?? 0,
    });
  }
}
