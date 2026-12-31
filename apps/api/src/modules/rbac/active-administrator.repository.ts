/** Asignación que se va a revocar y que, por tanto, no cuenta. */
export interface ExcludedAssignment {
  readonly excludingMembershipId: string;
  readonly excludingRoleId: string;
}

/**
 * Puerto de lectura para `RBAC_LAST_ADMIN` (05-rbac, regla 5).
 *
 * Quien lo implemente debe leer dentro de la transacción que revoca y con el
 * bloqueo descrito en «Concurrencia» (README): sin él, dos revocaciones
 * simultáneas pueden dejar el tenant sin administradores.
 */
export abstract class ActiveAdministratorRepository {
  /**
   * Membresías distintas del tenant que conservan al menos una asignación a un
   * rol administrador (`isAdministratorRole`). Se excluye solo la pareja
   * membresía-rol indicada, no el resto de asignaciones de esa membresía ni las
   * demás asignaciones de ese rol.
   */
  abstract countActiveAdministrators(
    tenantId: string,
    excluded: ExcludedAssignment,
  ): Promise<number>;
}
