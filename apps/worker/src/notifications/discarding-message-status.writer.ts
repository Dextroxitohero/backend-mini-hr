import { Injectable } from '@nestjs/common';
import type { MessageStatusWriter } from '@app/notifications';

/**
 * Adaptador de runtime mientras no haya persistencia (ADR-009): no guarda nada.
 * Responde como si ningún mensaje coincidiera, así que el envío sigue igual y el
 * resultado solo queda en los logs, en el job y en la DLQ.
 */
@Injectable()
export class DiscardingMessageStatusWriter implements MessageStatusWriter {
  transition(): Promise<null> {
    return Promise.resolve(null);
  }
}
