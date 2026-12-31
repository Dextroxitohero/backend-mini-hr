import type { SchemaObject } from '@nestjs/swagger';
import { formatInstant } from '@app/common';
import {
  MESSAGE_STATUSES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_TYPES,
  maskEmail,
} from '@app/notifications';
import type { NotificationMessageRecord } from '@app/notifications';
import type { MessagePage } from './list-messages.use-case';
import { MAX_PAGE_LIMIT } from './message-input';

/** `NotificationMessage` del contrato (contracts/API.md §12.1). */
export interface MessageResponse extends Pick<
  NotificationMessageRecord,
  | 'id'
  | 'channel'
  | 'eventType'
  | 'templateCode'
  | 'templateVersion'
  | 'recipient'
  | 'status'
  | 'retryable'
  | 'attempts'
> {
  readonly createdAt: string;
  readonly sentAt: string | null;
  readonly deliveredAt: string | null;
}

export interface MessagePageResponse {
  readonly items: readonly MessageResponse[];
  readonly page: {
    readonly limit: number;
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  };
}

const instantOrNull = (date: Date | null) => date && formatInstant(date);

/** Copia los campos uno a uno: nada más de lo guardado sale en la respuesta. */
export const toMessageResponse = (
  message: NotificationMessageRecord,
): MessageResponse => ({
  id: message.id,
  channel: message.channel,
  eventType: message.eventType,
  templateCode: message.templateCode,
  templateVersion: message.templateVersion,
  // Ya se guarda enmascarado, y enmascarar otra vez no lo cambia: es la segunda
  // barrera, por si un adaptador guarda la dirección completa.
  recipient: message.recipient && maskEmail(message.recipient),
  status: message.status,
  retryable: message.status === 'failed' && message.retryable,
  attempts: message.attempts,
  createdAt: formatInstant(message.createdAt),
  sentAt: instantOrNull(message.sentAt),
  deliveredAt: instantOrNull(message.deliveredAt),
});

export const toMessagePageResponse = (
  { items, nextCursor }: MessagePage,
  limit: number,
): MessagePageResponse => ({
  items: items.map(toMessageResponse),
  page: { limit, nextCursor, hasMore: nextCursor !== null },
});

const messageProperties: Record<string, SchemaObject> = {
  id: { type: 'string' },
  channel: { type: 'string', enum: [...NOTIFICATION_CHANNELS] },
  eventType: { type: 'string', enum: [...NOTIFICATION_EVENT_TYPES] },
  templateCode: { type: 'string' },
  templateVersion: { type: 'integer', minimum: 1 },
  recipient: {
    type: 'string',
    nullable: true,
    description: 'Siempre enmascarado; `null` si no se puede enmascarar.',
    example: 'j***@d***.com',
  },
  status: { type: 'string', enum: [...MESSAGE_STATUSES] },
  retryable: {
    type: 'boolean',
    description: 'Solo puede ser `true` con `status` `failed`.',
  },
  attempts: { type: 'integer', minimum: 0 },
  createdAt: { type: 'string', format: 'date-time' },
  sentAt: { type: 'string', format: 'date-time', nullable: true },
  deliveredAt: { type: 'string', format: 'date-time', nullable: true },
};

/** Esquemas OpenAPI de las respuestas. */
export const MESSAGE_SCHEMA: SchemaObject = {
  type: 'object',
  required: Object.keys(messageProperties),
  properties: messageProperties,
};

export const MESSAGE_PAGE_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['items', 'page'],
  properties: {
    items: { type: 'array', items: MESSAGE_SCHEMA },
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
