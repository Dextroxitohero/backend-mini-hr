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
   * Membresías distintas del tenant, sin restricción de empresa, que conservan
   * al menos una asignación a un rol administrador (`isAdministratorRole`). Se
   * excluye solo la pareja membresía-rol indicada, no el resto de asignaciones
   * de esa membresía ni las demás asignaciones de ese rol.
   *
   * El adaptador debe filtrar por el alcance de empresa persistido de cada
   * membresía (C-11 de ADR-009): solo cuenta si es `unrestricted`. Una
   * restringida no puede gestionar roles (D-11); si el alcance falta o no es
   * válido, tampoco cuenta.
   */
  abstract countActiveAdministrators(
    tenantId: string,
    excluded: ExcludedAssignment,
  ): Promise<number>;
}
