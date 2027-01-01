import { Injectable } from '@nestjs/common';
import { AppException } from '@app/common';
import type { EmailJobQueue, MessageRepository } from '@app/notifications';

const unavailable = (): Promise<never> =>
  Promise.reject(new AppException('SERVICE_UNAVAILABLE'));

/**
 * Adaptador de runtime del registro mientras no haya persistencia (ADR-009):
 * toda operación responde 503.
 */
@Injectable()
export class UnavailableMessageStore implements MessageRepository {
  readonly create = unavailable;
  readonly findById = unavailable;
  readonly list = unavailable;
  readonly transition = unavailable;
}

/**
 * La API aún no se conecta a la cola `email`: sin registro no hay nada que
 * encolar ni que reintentar.
 */
@Injectable()
export class UnavailableEmailJobQueue implements EmailJobQueue {
  readonly enqueue = unavailable;
  readonly find = unavailable;
  readonly discard = unavailable;
}
