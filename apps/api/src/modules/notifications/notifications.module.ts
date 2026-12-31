import { Module } from '@nestjs/common';
import { NotificationPreferenceRepository } from '@app/notifications';
import { GetPreferencesUseCase } from './preferences/get-preferences.use-case';
import { NotificationPreferencesController } from './preferences/notification-preferences.controller';
import { UnavailablePreferenceStore } from './preferences/unavailable-preference-store';
import { UpdatePreferencesUseCase } from './preferences/update-preferences.use-case';

/** 07-notifications en la API: preferencias propias (BE-07-006). */
@Module({
  controllers: [NotificationPreferencesController],
  providers: [
    GetPreferencesUseCase,
    UpdatePreferencesUseCase,
    // Sin persistencia hasta ADR-009: 503.
    {
      provide: NotificationPreferenceRepository,
      useClass: UnavailablePreferenceStore,
    },
  ],
})
export class NotificationsModule {}
