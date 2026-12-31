import { Injectable } from '@nestjs/common';
import { AppException } from '@app/common';
import type { RoleGrantTransactions } from '../role-grant.transactions';
import type {
  MembershipRepository,
  RoleAssignmentRepository,
} from './role-assignment.repository';

/**
 * Adaptador de runtime de los tres puertos mientras no haya persistencia
 * (ADR-009): toda operación responde 503.
 */
@Injectable()
export class UnavailableRoleGrantStore
  implements
    RoleGrantTransactions,
    MembershipRepository,
    RoleAssignmentRepository
{
  run(): Promise<never> {
    return this.unavailable();
  }

  findById(): Promise<never> {
    return this.unavailable();
  }

  listByMembership(): Promise<never> {
    return this.unavailable();
  }

  private unavailable(): Promise<never> {
    return Promise.reject(new AppException('SERVICE_UNAVAILABLE'));
  }
}
