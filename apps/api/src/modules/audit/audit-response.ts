import type { SchemaObject } from '@nestjs/swagger';
import {
  AUDIT_ACTIONS,
  AUDIT_ACTOR_TYPES,
  AUDIT_CHANGE_KINDS,
  AUDIT_OUTCOMES,
  AUDIT_RESOURCE_TYPES,
} from '@app/audit';
import type { AuditEvent } from '@app/audit';
import { formatInstant } from '@app/common';
import { MAX_PAGE_LIMIT } from './audit-input';
import type { AuditPage } from './search-audit-events.use-case';

/** `AuditEvent` del contrato (contracts/API.md §13.1). */
export interface AuditEventResponse extends Pick<
  AuditEvent,
  | 'id'
  | 'actor'
  | 'action'
  | 'resourceType'
  | 'resourceId'
  | 'tenantId'
  | 'companyId'
  | 'requestId'
  | 'outcome'
  | 'changes'
> {
  readonly occurredAt: string;
  /** Solo con `outcome` `denied`. */
  readonly reason?: string;
}

export interface AuditPageResponse {
  readonly items: readonly AuditEventResponse[];
  readonly page: {
    readonly limit: number;
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  };
}

/** Copia los campos uno a uno: nada más de lo guardado sale en la respuesta. */
export const toAuditEventResponse = (
  event: AuditEvent,
): AuditEventResponse => ({
  id: event.id,
  occurredAt: formatInstant(event.occurredAt),
  actor: { type: event.actor.type, id: event.actor.id },
  action: event.action,
  resourceType: event.resourceType,
  resourceId: event.resourceId,
  tenantId: event.tenantId,
  companyId: event.companyId,
  requestId: event.requestId,
  outcome: event.outcome,
  ...(event.outcome === 'denied' && { reason: event.reason }),
  changes: event.changes.map(({ field, change }) => ({ field, change })),
});

export const toAuditPageResponse = (
  { items, nextCursor }: AuditPage,
  limit: number,
): AuditPageResponse => ({
  items: items.map(toAuditEventResponse),
  page: { limit, nextCursor, hasMore: nextCursor !== null },
});

const nullableId: SchemaObject = { type: 'string', nullable: true };

const eventProperties: Record<string, SchemaObject> = {
  id: { type: 'string' },
  occurredAt: { type: 'string', format: 'date-time' },
  actor: {
    type: 'object',
    required: ['type', 'id'],
    properties: {
      type: { type: 'string', enum: [...AUDIT_ACTOR_TYPES] },
      id: nullableId,
    },
  },
  action: { type: 'string', enum: [...AUDIT_ACTIONS] },
  resourceType: { type: 'string', enum: [...AUDIT_RESOURCE_TYPES] },
  resourceId: nullableId,
  tenantId: { ...nullableId, description: '`null`: operación de plataforma.' },
  companyId: nullableId,
  requestId: nullableId,
  outcome: { type: 'string', enum: [...AUDIT_OUTCOMES] },
  reason: {
    type: 'string',
    description: 'Motivo en `snake_case`; solo con `outcome` `denied`.',
  },
  changes: {
    type: 'array',
    description: 'Nombres de campo y tipo de cambio, nunca valores.',
    items: {
      type: 'object',
      required: ['field', 'change'],
      properties: {
        field: { type: 'string' },
        change: { type: 'string', enum: [...AUDIT_CHANGE_KINDS] },
      },
    },
  },
};

/** Esquemas OpenAPI de las respuestas. */
export const AUDIT_EVENT_SCHEMA: SchemaObject = {
  type: 'object',
  required: Object.keys(eventProperties).filter((name) => name !== 'reason'),
  properties: eventProperties,
};

export const AUDIT_PAGE_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['items', 'page'],
  properties: {
    items: { type: 'array', items: AUDIT_EVENT_SCHEMA },
    page: {
      type: 'object',
      required: ['limit', 'nextCursor', 'hasMore'],
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: MAX_PAGE_LIMIT },
        nextCursor: { type: 'string', nullable: true },
        hasMore: { type: 'boolean' },
      },
    },
  },
};
