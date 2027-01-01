import { Injectable } from '@nestjs/common';
import type { AuditRepository } from '@app/audit';
import { AppException } from '@app/common';

const unavailable = (): Promise<never> =>
  Promise.reject(new AppException('SERVICE_UNAVAILABLE'));

/**
 * Adaptador de runtime mientras no haya persistencia (ADR-009): toda operación
 * responde 503.
 */
@Injectable()
export class UnavailableAuditRepository implements AuditRepository {
  readonly append = unavailable;
  readonly findById = unavailable;
  readonly search = unavailable;
}
