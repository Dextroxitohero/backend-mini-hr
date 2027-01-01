import { Logger } from '@nestjs/common';
import { isAuditId, recordAudit } from '@app/audit';
import type { AuditAttempt, AuditSink } from '@app/audit';

const logger = new Logger('SystemAudit');

/** De quién es el evento. `'platform'` lo ve la plataforma, no un tenant. */
export type SystemAuditScope = { readonly tenantId: string } | 'platform';

/** Lo que indica un processor: todo menos el actor, y el ámbito explícito. */
export type SystemAuditAttempt = Omit<AuditAttempt, 'actor' | 'tenantId'> & {
  readonly scope: SystemAuditScope;
};

/**
 * Registra una operación que hace el Worker por su cuenta: `actor` es siempre
 * `{ type: 'system', id: null }` (contracts/API.md §13.1). Como `recordAudit`, no
 * espera ni lanza.
 *
 * Llamar dentro del contexto del job (`handle`, `afterFailed` o un listener que
 * lo restaure con `contextOfJob`): de ahí sale el `requestId` de la petición que
 * lo encoló.
 *
 * `JobContext.tenantId` no compila como `scope.tenantId` sin comprobarlo: su
 * `null` significa «desconocido», no «plataforma». Si aun así llega un tenant
 * desconocido o inválido, no se registra el evento y queda un aviso en el log:
 * como evento de plataforma, lo vería quien no debe (12-audit, regla 6).
 */
export function recordSystemAudit(
  sink: AuditSink,
  { scope, ...attempt }: SystemAuditAttempt,
  reason?: string,
): void {
  const tenantId = scope === 'platform' ? null : tenantOf(scope);
  if (tenantId === undefined) {
    warnUnknownTenant();
    return;
  }
  recordAudit(
    sink,
    { ...attempt, tenantId, actor: { type: 'system', id: null } },
    reason,
  );
}

/** `undefined` si no es un id válido; el tipo no protege de un dato sin tipar. */
function tenantOf(scope: { readonly tenantId: unknown }): string | undefined {
  const tenantId = (scope as Partial<typeof scope> | null | undefined)
    ?.tenantId;
  return isAuditId(tenantId) ? tenantId : undefined;
}

/** Sin el valor rechazado. El `requestId` lo añade el logger. */
function warnUnknownTenant(): void {
  try {
    logger.warn({
      msg: 'system audit event skipped',
      reason: 'unknown_tenant',
    });
  } catch {
    // Sin log disponible, el job sigue adelante.
  }
}
