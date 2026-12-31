import { Injectable } from '@nestjs/common';
import { AppException } from '@app/common';
import type { RoleRepository, RoleUsageRepository } from './role.repository';

/**
 * Adaptador de runtime de ambos puertos mientras no haya persistencia
 * (ADR-009): toda operación responde 503.
 */
@Injectable()
export class UnavailableRoleStore
  implements RoleRepository, RoleUsageRepository
{
  findById(): Promise<never> {
    return this.unavailable();
  }

  list(): Promise<never> {
    return this.unavailable();
  }

  create(): Promise<never> {
    return this.unavailable();
  }

  update(): Promise<never> {
    return this.unavailable();
  }

  delete(): Promise<never> {
    return this.unavailable();
  }

  hasAssignments(): Promise<never> {
    return this.unavailable();
  }

  private unavailable(): Promise<never> {
    return Promise.reject(new AppException('SERVICE_UNAVAILABLE'));
  }
}
