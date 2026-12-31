import { Injectable } from '@nestjs/common';
import { AppException } from '@app/common';
import type { TenantOwned } from './assert-same-tenant';
import type { AuthorizationContext } from './authorization-context';
import { copyCompanyAccess, hasPermissions, isId } from './has-permissions';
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
 * ruta (`isGranted`) y los casos de uso, a nivel de recurso (`assertCanAccess`,
 * o `can` si solo necesitan saberlo).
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
   * Un `false` por el recurso se responde con 404, no con 403 (contracts/API.md
   * §11.5): para eso está {@link assertCanAccess}.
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

    const access = copyCompanyAccess(context.companyAccess);
    if (!access) return false;
    if (
      access.kind === 'restricted' &&
      !(companyId && access.companyIds.includes(companyId))
    ) {
      return false;
    }

    // Un contexto `self` solo tiene permisos `self`: esto también lo cubre.
    return (
      this.catalog.get(permission)?.scope !== 'self' ||
      ownerUserId === context.userId
    );
  }

  /**
   * Para los casos de uso, tras cargar un recurso por id. Lanza `NOT_FOUND` si
   * no existe o si el contexto no lo alcanza: es de otro tenant, de una empresa
   * ajena o, con un permiso `self`, de otro usuario. La respuesta es la misma en
   * todos los casos, para no revelar que existe (contracts/API.md §11.5).
   *
   * Sin el permiso lanza `FORBIDDEN`, exista o no el recurso.
   */
  assertCanAccess<T extends AccessResource>(
    context: AuthorizationContext,
    permission: string,
    resource: T | null | undefined,
  ): asserts resource is T {
    if (!this.isGranted(context, [permission])) {
      throw new AppException('FORBIDDEN');
    }
    if (!resource || !this.can(context, permission, resource)) {
      throw new AppException('NOT_FOUND');
    }
  }
}
