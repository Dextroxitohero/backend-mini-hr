import { Logger } from '@nestjs/common';
import { RequestContext } from '@app/common';
import type { AuditAttempt } from './audit-event';
import type { AuditSink } from './audit-sink';
import { AuditEventError, buildAuditEvent } from './build-audit-event';

const logger = new Logger('AuditSink');
const ERROR_NAME_FORMAT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * Registra una operación, con el `reason` de la denegación o sin él si se
 * completó. No espera ni lanza: ni la denegación ni un cambio ya guardado
 * dependen de la auditoría (12-audit, regla 4).
 *
 * El `requestId` sale de `RequestContext`. Los avisos del log no llevan el
 * mensaje del error ni los valores rechazados: podrían contener datos privados.
 */
export function recordAudit(
  sink: AuditSink,
  attempt: AuditAttempt,
  reason?: string,
): void {
  try {
    const { event, discarded } = buildAuditEvent(
      attempt,
      reason,
      RequestContext.requestId(),
    );
    const { action } = event;
    if (discarded.length > 0) {
      logError(() => ({ msg: 'audit event incomplete', action, discarded }));
    }
    const onFailure = (error: unknown): void =>
      logError(() => ({
        msg: 'audit sink failed',
        action,
        ...(event.reason && { reason: event.reason }),
        errorName: errorNameOf(error),
      }));
    try {
      sink.record(event).catch(onFailure);
    } catch (error) {
      onFailure(error);
    }
  } catch (error) {
    logError(() => ({
      msg: 'audit event rejected',
      ...(error instanceof AuditEventError && { field: error.field }),
    }));
  }
}

/** `name` lo puede poner cualquiera: solo sale si es un identificador corto. */
function errorNameOf(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const name: unknown = error.name;
  return typeof name === 'string' && ERROR_NAME_FORMAT.test(name)
    ? name
    : 'Error';
}

function logError(entry: () => object): void {
  try {
    logger.error(entry());
  } catch {
    // Sin log disponible, la operación sigue adelante.
  }
}
