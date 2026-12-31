import { Injectable } from '@nestjs/common';
import {
  NotificationPreferenceRepository,
  resolvePreferences,
} from '@app/notifications';
import type { NotificationPreference } from '@app/notifications';
import type { PreferenceOwner } from './preference-owner';

@Injectable()
export class GetPreferencesUseCase {
  constructor(private readonly preferences: NotificationPreferenceRepository) {}

  async execute({
    tenantId,
    userId,
  }: PreferenceOwner): Promise<NotificationPreference[]> {
    const records = await this.preferences.findByUser(tenantId, userId);
    return resolvePreferences(tenantId, userId, records);
  }
}
