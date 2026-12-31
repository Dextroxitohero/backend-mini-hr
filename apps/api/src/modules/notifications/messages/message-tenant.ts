import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';

/** Los mensajes son de un tenant: un contexto de plataforma no tiene (403). */
export function tenantOf({ tenantId }: AuthorizationContext): string {
  if (tenantId === null) throw new AppException('FORBIDDEN');
  return tenantId;
}
