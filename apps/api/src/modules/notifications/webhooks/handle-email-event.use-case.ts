import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '@app/common';
import {
  MessageRepository,
  ProcessedEventStore,
  ProviderMessageLocator,
  RESEND_PROVIDER,
  carriesSecrets,
  parseResendEvent,
  toDelivered,
  toUndelivered,
} from '@app/notifications';
import type {
  DeliveryEvent,
  DeliveryOutcome,
  MessageTransition,
  NotificationMessageRecord,
} from '@app/notifications';

/**
 * - `applied`: el mensaje cambió de estado.
 * - `repeated`: el aviso ya se había atendido.
 * - `ignored_event`: su tipo no cambia ningún estado, o no se entiende.
 * - `unknown_message`: ningún mensaje tiene ese id del proveedor.
 * - `invalid_transition`: el estado del mensaje no admite el cambio.
 */
type EventResult =
  | 'applied'
  | 'repeated'
  | 'ignored_event'
  | 'unknown_message'
  | 'invalid_transition';

/**
 * Aplica un aviso de Resend con la firma ya verificada. Nada de esto es un error
 * para el proveedor; solo lo es un fallo del registro, que responde 503 para que
 * lo reintente.
 */
@Injectable()
export class HandleEmailEventUseCase {
  private readonly logger = new Logger(HandleEmailEventUseCase.name);

  constructor(
    private readonly events: ProcessedEventStore,
    private readonly locator: ProviderMessageLocator,
    private readonly messages: MessageRepository,
  ) {}

  async execute(eventId: string, body: Buffer): Promise<void> {
    const event = parseResendEvent(body, new Date());
    const { type } = event;
    let result: EventResult;
    try {
      result = await this.apply(eventId, event);
    } catch {
      // Sin el error original: el del registro puede llevar datos del mensaje.
      this.logger.error({
        msg: 'No se pudo atender un aviso de correo',
        eventId,
        type,
        result: 'error',
      });
      throw new AppException('SERVICE_UNAVAILABLE');
    }
    this.logger.log({ msg: 'Aviso de correo', eventId, type, result });
  }

  /**
   * El aviso se guarda después de aplicarlo: si algo falla antes, el reintento lo
   * repite en vez de perderlo. Dos copias a la vez no cambian nada dos veces,
   * porque la transición es una escritura condicional.
   */
  private async apply(
    eventId: string,
    { outcome, providerMessageId }: DeliveryEvent,
  ): Promise<EventResult> {
    if (!outcome || providerMessageId === null) return 'ignored_event';
    if (await this.events.has(RESEND_PROVIDER, eventId)) return 'repeated';

    const message = await this.locator.findByProviderMessageId(
      RESEND_PROVIDER,
      providerMessageId,
    );
    // No se guarda: si el aviso se adelantó al registro del envío, se puede
    // repetir desde el panel de Resend.
    if (!message) return 'unknown_message';

    const changed = await this.messages.transition(
      message.tenantId,
      message.idempotencyKey,
      transitionFor(outcome, message),
    );
    await this.events.add(RESEND_PROVIDER, eventId);
    return changed ? 'applied' : 'invalid_transition';
  }
}

function transitionFor(
  outcome: DeliveryOutcome,
  { templateCode, templateVersion }: NotificationMessageRecord,
): MessageTransition {
  if (outcome.kind === 'delivered') return toDelivered(outcome.at);
  return toUndelivered({
    failureReason: outcome.failureReason,
    // Sin sus secretos, ya borrados, no se puede volver a enviar.
    retryable:
      outcome.retryable && !carriesSecrets(templateCode, templateVersion),
  });
}
