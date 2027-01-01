import { recordAudit } from '@app/audit';
import type { AuditAttempt, AuditSink } from '@app/audit';

/** Lo que indica un processor: todo menos el actor. */
export type SystemAuditAttempt = Omit<AuditAttempt, 'actor'>;

/**
 * Registra una operación que hace el Worker por su cuenta: `actor` es siempre
 * `{ type: 'system', id: null }` (contracts/API.md §13.1). Como `recordAudit`, no
 * espera ni lanza.
 *
 * Llamar dentro del contexto del job (`handle`, `afterFailed` o un listener que
 * lo restaure con `contextOfJob`): de ahí sale el `requestId` de la petición que
 * lo encoló.
 *
 * `tenantId` lo indica quien llama. En un evento, `null` significa «operación de
 * plataforma»; en `JobContext`, solo que no se conoce el tenant. No pasar uno por
 * el otro: sin el tenant de un recurso de tenant, no se registra el evento.
 */
export function recordSystemAudit(
  sink: AuditSink,
  attempt: SystemAuditAttempt,
  reason?: string,
): void {
  recordAudit(
    sink,
    { ...attempt, actor: { type: 'system', id: null } },
    reason,
  );
}
