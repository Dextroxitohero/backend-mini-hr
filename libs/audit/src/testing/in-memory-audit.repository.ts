import { randomUUID } from 'node:crypto';
import { AuditRepository } from '../audit.repository';
import type {
  AuditPosition,
  AuditScope,
  AuditSearchQuery,
} from '../audit.repository';
import type { AuditEvent, NewAuditEvent } from '../audit-event';

/**
 * Solo para Jest: no está en el índice de `@app/audit` y no se registra en
 * ningún módulo. Guarda y devuelve copias congeladas.
 */
export class InMemoryAuditRepository extends AuditRepository {
  readonly #events: AuditEvent[] = [];

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = randomUUID,
  ) {
    super();
  }

  append(event: NewAuditEvent): Promise<AuditEvent> {
    const base = {
      id: this.newId(),
      occurredAt: this.now(),
      actor: { type: event.actor.type, id: event.actor.id },
      action: event.action,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      tenantId: event.tenantId,
      companyId: event.companyId ?? null,
      requestId: event.requestId,
      changes: (event.changes ?? []).map(({ field, change }) => ({
        field,
        change,
      })),
    };
    const stored: AuditEvent =
      event.outcome === 'denied'
        ? { ...base, outcome: 'denied', reason: event.reason }
        : { ...base, outcome: 'succeeded' };
    this.#events.push(stored);
    return Promise.resolve(snapshot(stored));
  }

  findById(scope: AuditScope, eventId: string): Promise<AuditEvent | null> {
    const inScope = scopeFilter(scope);
    const found = this.#events.find(
      (event) => event.id === eventId && inScope(event),
    );
    return Promise.resolve(found ? snapshot(found) : null);
  }

  search(
    scope: AuditScope,
    query: AuditSearchQuery,
  ): Promise<readonly AuditEvent[]> {
    const { after, descending, limit } = query;
    const direction = descending ? -1 : 1;
    const order = (a: AuditPosition, b: AuditPosition): number =>
      direction * comparePosition(a, b);
    const inScope = scopeFilter(scope);
    return Promise.resolve(
      this.#events
        .filter((event) => inScope(event) && matches(event, query))
        .filter((event) => !after || order(event, after) > 0)
        .sort(order)
        .slice(0, limit)
        .map(snapshot),
    );
  }
}

/** Un ámbito desconocido o sin tenant es un error, nunca «todos los eventos». */
function scopeFilter(scope: AuditScope): (event: AuditEvent) => boolean {
  if (scope.kind === 'platform') return ({ tenantId }) => tenantId === null;
  if (!scope.tenantId) throw new TypeError('Ámbito de auditoría sin tenant');
  switch (scope.kind) {
    case 'tenant':
      return ({ tenantId }) => tenantId === scope.tenantId;
    case 'companies':
      return ({ tenantId, companyId }) =>
        tenantId === scope.tenantId &&
        companyId !== null &&
        scope.companyIds.includes(companyId);
    default:
      throw new TypeError('Ámbito de auditoría desconocido');
  }
}

const matches = (event: AuditEvent, query: AuditSearchQuery): boolean =>
  (query.actorId === undefined || event.actor.id === query.actorId) &&
  (query.resourceType === undefined ||
    event.resourceType === query.resourceType) &&
  (query.resourceId === undefined || event.resourceId === query.resourceId) &&
  (query.action === undefined || event.action === query.action) &&
  (query.outcome === undefined || event.outcome === query.outcome) &&
  (query.requestId === undefined || event.requestId === query.requestId) &&
  event.occurredAt >= query.from &&
  event.occurredAt < query.to;

function comparePosition(a: AuditPosition, b: AuditPosition): number {
  const byDate = a.occurredAt.getTime() - b.occurredAt.getTime();
  if (byDate !== 0) return byDate;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

/** Copia nueva: ni quien la recibe ni su fecha pueden cambiar lo guardado. */
function snapshot(event: AuditEvent): AuditEvent {
  const copy = structuredClone(event);
  Object.freeze(copy.actor);
  copy.changes.forEach((change) => Object.freeze(change));
  Object.freeze(copy.changes);
  return Object.freeze(copy);
}
