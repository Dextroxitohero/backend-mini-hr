import { AppException } from '@app/common';
import type { AuthorizationContext } from './authorization-context';
import { isAuthorizationContext } from './has-permissions';

/** Recurso con dueño; `tenantId` es `null` si es de plataforma. */
export interface TenantOwned {
  readonly tenantId: string | null;
}

/**
 * Tras cargar un recurso por id, lanza `NOT_FOUND` si no existe o si es de otro
 * tenant. La respuesta es la misma en ambos casos,
 * para no revelar que existe (contracts/API.md §5). Un contexto de plataforma
 * solo alcanza recursos de plataforma, y uno de tenant, solo los suyos.
 *
 * **Solo comprueba el tenant**, no la empresa ni el dueño: un contexto `self`
 * pasa con un recurso de otro usuario del mismo tenant. Los casos de uso deben
 * llamar a `AccessPolicy.assertCanAccess`, que comprueba los tres.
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
