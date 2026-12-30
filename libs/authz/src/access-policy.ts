import { Injectable } from '@nestjs/common';
import type { TenantOwned } from './assert-same-tenant';
import type { AuthorizationContext } from './authorization-context';
import { copyStringList, hasPermissions, isId } from './has-permissions';
import { PermissionCatalog } from './permission-catalog';
import { PermissionEvaluator } from './permission-evaluator';

/** Datos de un recurso, ya cargado, que deciden quién lo alcanza. */
export interface AccessResource extends TenantOwned {
  /** Empresa a la que pertenece; sin ella, el recurso es de todo el tenant. */
  readonly companyId?: string | null;
  /** Usuario dueño del recurso, para los permisos de ámbito `self`. */
  readonly ownerUserId?: string | null;
}

const isOptionalId = (value: unknown): boolean =>
  value === undefined || value === null || isId(value);

/**
 * Decide con los permisos efectivos del contexto. El guard la usa a nivel de
 * ruta (`isGranted`) y los casos de uso, a nivel de recurso (`can`).
 */
@Injectable()
export class AccessPolicy extends PermissionEvaluator {
  constructor(private readonly catalog: PermissionCatalog) {
    super();
  }

  isGranted(
    context: AuthorizationContext,
    required: readonly string[],
  ): boolean {
    return hasPermissions(context, required, this.catalog);
  }

  /**
   * `true` si el contexto tiene el permiso y, cuando se indica un recurso, este
   * es de su tenant, de una de sus empresas (si está restringido a algunas) y,
   * con un permiso `self`, del propio usuario. Con datos fuera de tipo, `false`.
   *
   * Sin recurso solo comprueba el permiso. Un recurso que no se encontró
   * (`undefined` o `null`) no equivale a omitirlo: se deniega.
   *
   * Convención de errores: el caso de uso llama antes a `assertSameTenant`, que
   * responde 404 si el recurso es de otro tenant (contracts/API.md §5); un
   * `false` posterior es 403.
   */
  can(
    context: AuthorizationContext,
    permission: string,
    ...target: [] | [resource: AccessResource]
  ): boolean {
    if (!this.isGranted(context, [permission])) return false;
    if (target.length === 0) return true;

    const resource: AccessResource | null | undefined = target[0];
    if (typeof resource !== 'object' || resource === null) return false;
    const { tenantId, companyId, ownerUserId } = resource;
    if (tenantId !== context.tenantId) return false;
    if (!isOptionalId(companyId) || !isOptionalId(ownerUserId)) return false;

    const companyIds = copyStringList(context.companyIds);
    if (!companyIds) return false;
    if (companyIds.length > 0 && !(companyId && companyIds.includes(companyId)))
      return false;

    // Un contexto `self` solo tiene permisos `self`: esto también lo cubre.
    return (
      this.catalog.get(permission)?.scope !== 'self' ||
      ownerUserId === context.userId
    );
  }
}
