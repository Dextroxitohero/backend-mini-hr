import type { RoleRecord } from '@app/authz';
import type { ActiveAdministratorRepository } from './active-administrator.repository';
import type {
  MembershipRepository,
  RoleAssignment,
} from './role-assignments/role-assignment.repository';
import type { RoleDetail } from './roles/role.repository';

/** Rol con todo lo que hace falta para decidir si se puede otorgar o revocar. */
export type GrantRole = RoleDetail & Pick<RoleRecord, 'active'>;

/**
 * Lecturas y escrituras de una transacción de {@link RoleGrantTransactions}.
 * Como en el resto de puertos, todo método exige el tenant y filtra por él.
 */
export interface RoleGrantTransaction {
  readonly roles: {
    findById(tenantId: string, roleId: string): Promise<GrantRole | null>;
    /** Sustituye todos los permisos del rol y actualiza `updatedAt`. */
    replacePermissions(
      tenantId: string,
      roleId: string,
      permissionKeys: readonly string[],
    ): Promise<RoleDetail>;
  };
  readonly memberships: MembershipRepository;
  readonly assignments: {
    find(
      tenantId: string,
      membershipId: string,
      roleId: string,
    ): Promise<RoleAssignment | null>;
    /** El adaptador pone la fecha. */
    create(
      tenantId: string,
      assignment: Pick<
        RoleAssignment,
        'membershipId' | 'roleId' | 'assignedBy'
      >,
    ): Promise<RoleAssignment>;
    delete(
      tenantId: string,
      membershipId: string,
      roleId: string,
    ): Promise<void>;
  };
  readonly administrators: ActiveAdministratorRepository;
}

/**
 * Puerto para cambiar los permisos de un rol y para asignar o revocar roles: lo
 * que se decide con una lectura sigue siendo cierto al escribir.
 *
 * Quien lo implemente debe garantizar que las transacciones de un mismo tenant
 * se comportan como si se ejecutaran una detrás de otra. En PostgreSQL, una de
 * estas dos opciones; leer y escribir en la misma transacción no basta:
 *
 * - bloquear la fila del tenant con `SELECT … FOR NO KEY UPDATE` antes de la
 *   primera lectura y hasta confirmar. Excluye a otra transacción igual y, a
 *   diferencia de `FOR UPDATE`, no frena las inserciones de otros módulos con una
 *   FK al tenant. **Bloquear solo la fila del rol o la asignación no basta:** dos
 *   revocaciones simultáneas de administradores con roles distintos bloquearían
 *   filas distintas y dejarían al tenant sin ninguno;
 * - `SERIALIZABLE`, repitiendo `work` completo si hay conflicto.
 *
 * También respetan ese orden las demás escrituras de roles, asignaciones y
 * membresías del tenant. Más detalle y alternativas, en «Concurrencia» (README).
 */
export abstract class RoleGrantTransactions {
  /**
   * Ejecuta `work` y confirma. Si algo falla, no guarda nada, y entonces:
   *
   * - **Conflicto de serialización (`40001`) o interbloqueo (`40P01`):** repite
   *   `work` completo en una transacción nueva, con un límite de intentos. Puede
   *   surgir al confirmar o en una consulta de `tx`, y en ese caso es `work` quien
   *   lanza: también se repite. Al agotar los intentos, propaga el error.
   * - **Cualquier otro error de `work`** (`404`, `422`, `409`…): lo propaga sin
   *   repetir.
   *
   * Por eso `work` no captura los errores de `tx` y solo tiene efectos a través de
   * él: un cambio se audita después de confirmar.
   */
  abstract run<T>(
    tenantId: string,
    work: (tx: RoleGrantTransaction) => Promise<T>,
  ): Promise<T>;
}
