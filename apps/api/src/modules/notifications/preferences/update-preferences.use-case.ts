import { Injectable } from '@nestjs/common';
import { AppException } from '@app/common';
import {
  NotificationPreferenceRepository,
  isCriticalEvent,
  resolvePreferences,
} from '@app/notifications';
import type {
  NotificationPreference,
  NotificationPreferenceSetting,
} from '@app/notifications';
import type { PreferenceOwner } from './preference-owner';

/** Sustituye las preferencias indicadas y devuelve todas. */
@Injectable()
export class UpdatePreferencesUseCase {
  constructor(private readonly preferences: NotificationPreferenceRepository) {}

  async execute(
    { tenantId, userId }: PreferenceOwner,
    settings: readonly NotificationPreferenceSetting[],
  ): Promise<NotificationPreference[]> {
    assertNoCriticalDisabled(settings);
    const records = await this.preferences.save(tenantId, userId, settings);
    return resolvePreferences(tenantId, userId, records);
  }
}

/** Un solo tipo crítico desactivado rechaza el lote completo (§12.3). */
function assertNoCriticalDisabled(
  settings: readonly NotificationPreferenceSetting[],
): void {
  const disabled = new Set(
    settings
      .filter(
        ({ eventType, allowed }) => !allowed && isCriticalEvent(eventType),
      )
      .map(({ eventType }) => eventType),
  );
  if (disabled.size === 0) return;
  throw new AppException('NOTIFICATIONS_CRITICAL_PREFERENCE', {
    status: 422,
    message: 'Las notificaciones de seguridad no se pueden desactivar.',
    details: [...disabled].map((eventType) => ({
      field: 'items',
      issue: 'critical_preference',
      eventType,
    })),
  });
}
