import type { RoleRecord } from '@app/authz';

/** Rol guardado, sin sus permisos. */
export interface RoleSummary extends Pick<
  RoleRecord,
  'id' | 'scope' | 'tenantId' | 'name' | 'type'
> {
  readonly description: string | null;
  readonly permissionCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Rol guardado, con sus permisos en lugar del recuento. */
export type RoleDetail = Omit<RoleSummary, 'permissionCount'> &
  Pick<RoleRecord, 'permissionKeys'>;

/** Nombre visible y clave con la que se compara (`roleNameKey`). */
export interface RoleNaming {
  readonly name: string;
  readonly nameKey: string;
}

export interface RoleData extends RoleNaming {
  readonly description: string | null;
  readonly permissionKeys: readonly string[];
}

/** Solo lo que cambia; `description: null` la borra. */
export interface RoleChanges {
  readonly naming?: RoleNaming;
  readonly description?: string | null;
}

/** Último rol de una página: el siguiente va justo detrás. */
export interface RolePosition {
  /** `nameKey` al ordenar por nombre; instante ISO-8601 UTC al ordenar por fecha. */
  readonly key: string;
  readonly id: string;
}

export interface RoleListQuery {
  readonly type?: RoleSummary['type'];
  readonly sortBy: 'name' | 'createdAt';
  readonly descending: boolean;
  readonly limit: number;
  readonly after?: RolePosition;
}

/**
 * Puerto de roles. Todo método exige el tenant y filtra por él: un rol de otro
 * tenant es como uno que no existe. En las lecturas, `null` son solo los roles de
 * plataforma, nunca los de todos los tenants.
 *
 * Las escrituras son atómicas y devuelven el conflicto en vez de comprobarse
 * antes: entre una lectura y la escritura, otra petición puede usar el nombre o
 * asignar el rol. En PostgreSQL lo dan un índice único por tenant y `nameKey`, y
 * una FK `RESTRICT` desde las asignaciones.
 *
 * `update` y `delete` respetan además el bloqueo de `RoleGrantTransactions`: no
 * cambian ni eliminan un rol mientras una de esas transacciones lo usa.
 */
export abstract class RoleRepository {
  abstract findById(
    tenantId: string | null,
    roleId: string,
  ): Promise<RoleDetail | null>;

  /**
   * Como mucho `limit` roles posteriores a `after`, ordenados por `nameKey` o
   * `createdAt` y, si empatan, por `id`; `descending` invierte los dos. El orden y
   * la comparación con `after` usan el mismo criterio, y las fechas, precisión
   * de milisegundos: con más, el cursor saltaría o repetiría roles.
   */
  abstract list(
    tenantId: string | null,
    query: RoleListQuery,
  ): Promise<readonly RoleSummary[]>;

  /** Crea un rol `custom` y activo. `name_taken`: otro rol del tenant ya lo usa. */
  abstract create(
    tenantId: string,
    role: RoleData,
  ): Promise<
    | { readonly status: 'created'; readonly role: RoleDetail }
    | { readonly status: 'name_taken' }
  >;

  /** El propio rol no cuenta para `name_taken`. */
  abstract update(
    tenantId: string,
    roleId: string,
    changes: RoleChanges,
  ): Promise<
    | { readonly status: 'updated'; readonly role: RoleDetail }
    | { readonly status: 'name_taken' | 'not_found' }
  >;

  abstract delete(
    tenantId: string,
    roleId: string,
  ): Promise<'deleted' | 'in_use' | 'not_found'>;
}

/** Puerto de lectura de las asignaciones de un rol. */
export abstract class RoleUsageRepository {
  /**
   * `true` si alguna membresía del tenant tiene el rol, también si está
   * suspendida: al reactivarla lo recuperaría.
   */
  abstract hasAssignments(tenantId: string, roleId: string): Promise<boolean>;
}
