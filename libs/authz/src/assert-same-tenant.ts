import { AppException } from '@app/common';
import type { AuthorizationContext } from './authorization-context';
import { isAuthorizationContext } from './has-permissions';

/** Recurso con dueño; `tenantId` es `null` si es de plataforma. */
export interface TenantOwned {
  readonly tenantId: string | null;
}

/**
 * Para los casos de uso: tras cargar un recurso por id, lanza `NOT_FOUND` si
 * no existe o si es de otro tenant. La respuesta es la misma en ambos casos,
 * para no revelar que existe (contracts/API.md §5). Un contexto de plataforma
 * solo alcanza recursos de plataforma, y uno de tenant, solo los suyos.
 */
export function assertSameTenant<T extends TenantOwned>(
  context: AuthorizationContext,
  resource: T | null | undefined,
): asserts resource is T {
  if (
    !resource ||
    !isAuthorizationContext(context) ||
    resource.tenantId !== context.tenantId
  ) {
    throw new AppException('NOT_FOUND');
  }
}
