import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '@app/common';
import {
  MessageRepository,
  ProcessedEventStore,
  ProviderMessageLocator,
  RESEND_PROVIDER,
  parseResendEvent,
  toDelivered,
  toUndelivered,
} from '@app/notifications';
import type {
  DeliveryEvent,
  DeliveryOutcome,
  MessageTransition,
} from '@app/notifications';

/**
 * El Worker guarda el id del proveedor después de enviar, así que un aviso puede
 * adelantarse. Durante este plazo desde `created_at`, un mensaje desconocido
 * responde 503 para que Resend lo reintente.
 */
export const UNKNOWN_MESSAGE_RETRY_MS = 15 * 60_000;
/** Un `created_at` más adelantado que esto no es creíble. */
export const MAX_EVENT_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * - `applied`: el mensaje cambió de estado.
 * - `repeated`: el aviso ya se había atendido.
 * - `ignored_event`: su tipo no cambia ningún estado, o no se entiende.
 * - `early_event`: ningún mensaje tiene ese id del proveedor, pero el aviso es
 *   reciente: 503.
 * - `unknown_message`: lo mismo, con un aviso antiguo o sin hora válida.
 * - `invalid_transition`: el estado del mensaje no admite el cambio.
 */
type EventResult =
  | 'applied'
  | 'repeated'
  | 'ignored_event'
  | 'early_event'
  | 'unknown_message'
  | 'invalid_transition';

/**
 * Aplica un aviso de Resend con la firma ya verificada. Responde 503, para que el
 * proveedor lo reintente, si falla el registro o si el aviso se adelantó a su
 * mensaje. Lo demás no es un error para él.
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
    const now = new Date();
    const event = parseResendEvent(body, now);
    const { type } = event;
    let result: EventResult;
    try {
      result = await this.apply(eventId, event, now);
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
    if (result === 'early_event') throw new AppException('SERVICE_UNAVAILABLE');
  }

  /**
   * El aviso se guarda después de aplicarlo: si algo falla antes, el reintento lo
   * repite en vez de perderlo. Dos copias a la vez no cambian nada dos veces,
   * porque la transición es una escritura condicional.
   */
  private async apply(
    eventId: string,
    { outcome, providerMessageId, createdAt }: DeliveryEvent,
    now: Date,
  ): Promise<EventResult> {
    if (!outcome || providerMessageId === null) return 'ignored_event';
    if (await this.events.has(RESEND_PROVIDER, eventId)) return 'repeated';

    const message = await this.locator.findByProviderMessageId(
      RESEND_PROVIDER,
      providerMessageId,
    );
    // No se guarda en ningún caso: el reintento, o una repetición manual desde
    // el panel de Resend, debe poder aplicarse.
    if (!message) {
      return isRecent(createdAt, now) ? 'early_event' : 'unknown_message';
    }

    const changed = await this.messages.transition(
      message.tenantId,
      message.idempotencyKey,
      transitionFor(outcome),
    );
    await this.events.add(RESEND_PROVIDER, eventId);
    return changed ? 'applied' : 'invalid_transition';
  }
}

/**
 * Mide `created_at` y no `svix-timestamp`: la hora de la firma es nueva en cada
 * reintento, así que nunca sería antigua y el proveedor recibiría 503 siempre.
 */
function isRecent(createdAt: Date | null, now: Date): boolean {
  if (!createdAt) return false;
  const age = now.getTime() - createdAt.getTime();
  return age < UNKNOWN_MESSAGE_RETRY_MS && age >= -MAX_EVENT_CLOCK_SKEW_MS;
}

function transitionFor(outcome: DeliveryOutcome): MessageTransition {
  return outcome.kind === 'delivered'
    ? toDelivered(outcome.at)
    : toUndelivered(outcome.failureReason);
}
