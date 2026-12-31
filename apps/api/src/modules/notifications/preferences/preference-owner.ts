import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';

/** Dueño de las preferencias: siempre el usuario de la sesión, en su tenant. */
export interface PreferenceOwner {
  readonly tenantId: string;
  readonly userId: string;
}

/** Las preferencias son de un tenant: un contexto de plataforma no tiene (403). */
export function preferenceOwnerOf({
  tenantId,
  userId,
}: AuthorizationContext): PreferenceOwner {
  if (tenantId === null) throw new AppException('FORBIDDEN');
  return { tenantId, userId };
}
