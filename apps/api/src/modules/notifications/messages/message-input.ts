import { formatInstant, parseInstant, validationFailed } from '@app/common';
import type { Fields, Issues } from '@app/common';
import {
  MESSAGE_STATUSES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_TYPES,
} from '@app/notifications';
import type {
  MessageListQuery,
  MessagePosition,
  NotificationMessageRecord,
} from '@app/notifications';
import { isMessageId } from './message-id.pipe';

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
/** Valores de `sort` (contracts/API.md §12.2). */
export const MESSAGE_SORTS = ['createdAt', '-createdAt'] as const;
export type MessageSort = (typeof MESSAGE_SORTS)[number];
export const DEFAULT_MESSAGE_SORT: MessageSort = '-createdAt';

/** Consulta de `GET /notifications/messages`, validada. */
export interface ListMessagesInput extends Pick<
  MessageListQuery,
  'status' | 'channel' | 'eventType' | 'limit' | 'after'
> {
  readonly sort: MessageSort;
}

/**
 * Lanza un único `VALIDATION_FAILED` con todos los parámetros inválidos. Los
 * desconocidos se ignoran; los repetidos son inválidos (§11.4).
 */
export function parseListMessages(query: Fields): ListMessagesInput {
  const issues: Issues = [];
  const oneOf = <T extends string>(
    field: string,
    known: readonly T[],
  ): T | undefined => {
    const value = query[field];
    const match = known.find((candidate) => candidate === value);
    if (value !== undefined && !match) issues.push({ field, issue: 'invalid' });
    return match;
  };

  const { limit = String(DEFAULT_PAGE_LIMIT), cursor } = query;
  const size =
    typeof limit === 'string' && /^\d{1,3}$/.test(limit) ? Number(limit) : 0;
  if (size < 1 || size > MAX_PAGE_LIMIT) {
    issues.push({ field: 'limit', issue: 'out_of_range' });
  }
  const status = oneOf('status', MESSAGE_STATUSES);
  const channel = oneOf('channel', NOTIFICATION_CHANNELS);
  const eventType = oneOf('eventType', NOTIFICATION_EVENT_TYPES);
  const sort =
    query.sort === undefined
      ? DEFAULT_MESSAGE_SORT
      : oneOf('sort', MESSAGE_SORTS);

  // Sin un `sort` válido no se puede interpretar el cursor.
  const after =
    sort && typeof cursor === 'string'
      ? decodeMessageCursor(sort, cursor)
      : undefined;
  if (sort && cursor !== undefined && !after) {
    issues.push({ field: 'cursor', issue: 'invalid' });
  }
  if (issues.length > 0 || !sort) throw validationFailed(issues);
  return { limit: size, sort, status, channel, eventType, after };
}

/**
 * Cursor opaco: el orden y la posición del último mensaje de la página. No es
 * secreto ni da acceso a nada: el tenant sale siempre del contexto.
 */
export function encodeMessageCursor(
  sort: MessageSort,
  { createdAt, id }: NotificationMessageRecord,
): string {
  return Buffer.from(
    JSON.stringify([sort, formatInstant(createdAt), id]),
  ).toString('base64url');
}

/** `undefined` si el cursor no es válido o es de otro `sort`. */
function decodeMessageCursor(
  sort: MessageSort,
  cursor: string,
): MessagePosition | undefined {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (!Array.isArray(value) || value.length !== 3) return undefined;
    const [cursorSort, createdAt, id] = value as unknown[];
    if (cursorSort !== sort || !isMessageId(id)) return undefined;
    return { createdAt: new Date(parseInstant(createdAt as string)), id };
  } catch {
    return undefined;
  }
}
