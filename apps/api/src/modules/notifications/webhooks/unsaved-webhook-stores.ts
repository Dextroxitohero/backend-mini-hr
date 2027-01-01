import { Injectable } from '@nestjs/common';
import type {
  ProcessedEventStore,
  ProviderMessageLocator,
} from '@app/notifications';

/**
 * Adaptadores de runtime mientras no haya persistencia (ADR-009): no guardan
 * nada. Ningún mensaje está registrado, así que todo aviso con firma válida es de
 * un mensaje desconocido: no cambia nada y responde 503 si es reciente, o 204.
 */
@Injectable()
export class EmptyProviderMessageLocator implements ProviderMessageLocator {
  findByProviderMessageId(): Promise<null> {
    return Promise.resolve(null);
  }
}

@Injectable()
export class DiscardingProcessedEventStore implements ProcessedEventStore {
  has(): Promise<boolean> {
    return Promise.resolve(false);
  }

  add(): Promise<void> {
    return Promise.resolve();
  }
}
