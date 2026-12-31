import { AppException } from '@app/common';
import type {
  AuthorizationContext,
  ContextRole,
} from './authorization-context';
import { copyCompanyAccess } from './has-permissions';

/** `AuthorizationContext` del contrato (contracts/API.md §11.1). */
export interface PublicAuthorizationContext {
  readonly userId: string;
  readonly scope: AuthorizationContext['scope'];
  readonly tenantId: string | null;
  /** `[]` solo si no hay restricción de empresa o no aplica (§11.5). */
  readonly companyIds: readonly string[];
  readonly roles: readonly ContextRole[];
  readonly permissions: readonly string[];
}

/**
 * Forma pública del contexto, solo para responder al cliente: no sirve para
 * decidir el acceso. Un alcance de empresa inválido lanza `FORBIDDEN`; nunca
 * sale como `companyIds: []`.
 */
export function toPublicAuthorizationContext(
  context: AuthorizationContext,
): PublicAuthorizationContext {
  const { userId, scope, tenantId, roles, permissions } = context;
  const access = copyCompanyAccess(context.companyAccess);
  if (!access) throw new AppException('FORBIDDEN');
  return {
    userId,
    scope,
    tenantId,
    companyIds: access.kind === 'restricted' ? access.companyIds : [],
    roles: roles.map(({ id, name, type }) => ({ id, name, type })),
    permissions,
  };
}
