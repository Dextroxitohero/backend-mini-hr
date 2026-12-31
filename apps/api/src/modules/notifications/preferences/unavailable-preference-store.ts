import { Injectable } from '@nestjs/common';
import { AppException } from '@app/common';
import type { NotificationPreferenceRepository } from '@app/notifications';

/**
 * Adaptador de runtime mientras no haya persistencia (ADR-009): toda operación
 * responde 503.
 */
@Injectable()
export class UnavailablePreferenceStore implements NotificationPreferenceRepository {
  findByUser(): Promise<never> {
    return this.unavailable();
  }

  save(): Promise<never> {
    return this.unavailable();
  }

  private unavailable(): Promise<never> {
    return Promise.reject(new AppException('SERVICE_UNAVAILABLE'));
  }
}
