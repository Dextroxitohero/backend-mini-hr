import { hasControlCharacter, isValidRequestId } from '@app/common';
import { isAuditAction, isAuditResourceType } from './audit-catalog';
import { copyAuditChanges } from './audit-change';
import { AUDIT_ACTOR_TYPES } from './audit-event';
import type {
  AuditActorType,
  AuditAttempt,
  NewAuditEvent,
} from './audit-event';

/** Dato que impide registrar el evento. No lleva el valor recibido. */
export class AuditEventError extends Error {
  override readonly name = 'AuditEventError';

  constructor(
    readonly field: 'actor' | 'action' | 'resourceType' | 'tenantId' | 'reason',
  ) {
    super(`Evento de auditoría inválido: ${field}`);
  }
}

/** Dato secundario que se descarta sin perder el evento. */
export type DiscardedAuditField =
  'actor.id' | 'resourceId' | 'companyId' | 'changes';

const MAX_ID_LENGTH = 128;
/**
 * Un recurso compuesto son dos ids de 128 y la barra, `<membershipId>/<roleId>`:
 * 257, el mismo límite que el filtro `resourceId` de contracts/API.md §13.2.
 */
const MAX_RESOURCE_ID_LENGTH = 2 * MAX_ID_LENGTH + 1;
const REASON_FORMAT = /^[a-z][a-z0-9_]{0,63}$/;

const isOpaqueId = (
  value: unknown,
  maxLength = MAX_ID_LENGTH,
): value is string =>
  typeof value === 'string' &&
  value !== '' &&
  value.length <= maxLength &&
  !hasControlCharacter(value);

const isActorType = (value: unknown): value is AuditActorType =>
  (AUDIT_ACTOR_TYPES as readonly unknown[]).includes(value);

/**
 * Construye el evento campo a campo: cualquier otra propiedad que traiga
 * `attempt`, `actor` o un cambio se queda fuera.
 *
 * Lanza `AuditEventError` si falla algo sin lo que el evento engaña. El tenant
 * está entre ellos: cambiarlo por `null` mostraría el evento en plataforma. Lo
 * demás se descarta y se indica en `discarded`, para no perder el hecho.
 */
export function buildAuditEvent(
  attempt: AuditAttempt,
  reason: string | undefined,
  requestId: string | undefined,
): { event: NewAuditEvent; discarded: DiscardedAuditField[] } {
  const { actor, action, resourceType, resourceId, tenantId } = attempt;
  const { companyId, changes } = attempt;
  const actorType: unknown = actor?.type;
  if (!isActorType(actorType)) throw new AuditEventError('actor');
  if (!isAuditAction(action)) throw new AuditEventError('action');
  if (!isAuditResourceType(resourceType)) {
    throw new AuditEventError('resourceType');
  }
  if (tenantId !== null && !isOpaqueId(tenantId)) {
    throw new AuditEventError('tenantId');
  }
  // `undefined` es lo único que significa «completado»: un motivo vacío no
  // puede convertir una denegación en un éxito.
  if (
    reason !== undefined &&
    !(typeof reason === 'string' && REASON_FORMAT.test(reason))
  ) {
    throw new AuditEventError('reason');
  }

  const discarded: DiscardedAuditField[] = [];
  const idOrNull = (
    value: unknown,
    field: DiscardedAuditField,
    maxLength?: number,
  ): string | null => {
    if (isOpaqueId(value, maxLength)) return value;
    if (value !== null) discarded.push(field);
    return null;
  };

  const safeChanges = changes === undefined ? [] : copyAuditChanges(changes);

  const base = {
    actor: { type: actorType, id: idOrNull(actor.id, 'actor.id') },
    action,
    resourceType,
    resourceId: idOrNull(resourceId, 'resourceId', MAX_RESOURCE_ID_LENGTH),
    tenantId,
    ...(companyId !== undefined && {
      companyId: idOrNull(companyId, 'companyId'),
    }),
    ...(changes !== undefined && { changes: safeChanges ?? [] }),
    requestId: isValidRequestId(requestId) ? requestId : null,
  };
  if (!safeChanges) discarded.push('changes');
  return {
    event:
      reason === undefined
        ? { ...base, outcome: 'succeeded' }
        : { ...base, outcome: 'denied', reason },
    discarded,
  };
}
