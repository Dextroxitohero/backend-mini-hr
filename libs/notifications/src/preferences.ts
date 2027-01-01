import { AppException } from '@app/common';
import { NOTIFICATION_COMBINATIONS, isCriticalEvent } from './event-catalog';
import type {
  NotificationChannel,
  NotificationCombination,
  NotificationEventType,
} from './event-catalog';

/** Lo que el usuario elige para una combinación. */
export interface NotificationPreferenceSetting extends NotificationCombination {
  readonly allowed: boolean;
}

/** `NotificationPreference` del contrato (contracts/API.md §12.1). */
export interface NotificationPreference extends NotificationPreferenceSetting {
  readonly critical: boolean;
}

/** Preferencia guardada, con su dueño. */
export interface NotificationPreferenceRecord extends NotificationPreferenceSetting {
  readonly tenantId: string;
  readonly userId: string;
}

/**
 * Todo lo guardado del usuario antes y después de una escritura, leído en su
 * misma transacción.
 */
export interface SavedPreferences {
  readonly before: readonly NotificationPreferenceRecord[];
  readonly after: readonly NotificationPreferenceRecord[];
}

/**
 * Puerto de preferencias; también es el token de Nest. `tenantId` y `userId`
 * salen siempre del contexto del servidor, nunca de la petición, y el adaptador
 * filtra por ambos.
 */
export abstract class NotificationPreferenceRepository {
  /** Solo lo guardado: una combinación sin registro no aparece. */
  abstract findByUser(
    tenantId: string,
    userId: string,
  ): Promise<readonly NotificationPreferenceRecord[]>;

  /**
   * Crea o sustituye las combinaciones indicadas, todas o ninguna, y no toca las
   * demás. Dos escrituras del mismo usuario se comportan como si fueran una
   * detrás de otra: cada una devuelve lo que de verdad cambió.
   */
  abstract save(
    tenantId: string,
    userId: string,
    settings: readonly NotificationPreferenceSetting[],
  ): Promise<SavedPreferences>;
}

/**
 * Preferencias efectivas: todas las combinaciones del catálogo. Sin registro se
 * permite, y un tipo crítico se permite aunque haya un registro que lo desactive.
 *
 * Un registro de otro usuario o tenant anula el resultado con `NOT_FOUND`: es la
 * segunda barrera, por si un adaptador no filtra.
 */
export function resolvePreferences(
  tenantId: string,
  userId: string,
  records: readonly NotificationPreferenceRecord[],
): NotificationPreference[] {
  if (records.some((r) => r.tenantId !== tenantId || r.userId !== userId)) {
    throw new AppException('NOT_FOUND');
  }
  return NOTIFICATION_COMBINATIONS.map(({ eventType, channel }) => {
    const critical = isCriticalEvent(eventType);
    const saved = records.find(
      (r) => r.eventType === eventType && r.channel === channel,
    );
    return {
      eventType,
      channel,
      allowed: critical || (saved?.allowed ?? true),
      critical,
    };
  });
}

/** Consulta previa a encolar un mensaje a un usuario. */
export class NotificationDeliveryPolicy {
  constructor(private readonly preferences: NotificationPreferenceRepository) {}

  /**
   * Un tipo crítico se permite siempre y sin leer nada: un OTP no depende de que
   * las preferencias estén disponibles. En los demás, un fallo al leer se
   * propaga: no se envía sin saber si el usuario lo desactivó.
   */
  async isDeliveryAllowed(
    tenantId: string,
    userId: string,
    eventType: NotificationEventType,
    channel: NotificationChannel,
  ): Promise<boolean> {
    if (isCriticalEvent(eventType)) return true;
    const records = await this.preferences.findByUser(tenantId, userId);
    return resolvePreferences(tenantId, userId, records).some(
      (p) => p.eventType === eventType && p.channel === channel && p.allowed,
    );
  }
}
