import type { AuditScope } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';

/**
 * Eventos que alcanza quien consulta (12-audit, regla 6). Sale solo del contexto
 * del servidor: ni los filtros ni el cursor pueden cambiarlo.
 */
export function auditScopeOf({
  tenantId,
  companyAccess,
}: AuthorizationContext): AuditScope {
  if (tenantId === null) return { kind: 'platform' };
  return companyAccess.kind === 'restricted'
    ? { kind: 'companies', tenantId, companyIds: companyAccess.companyIds }
    : { kind: 'tenant', tenantId };
}
