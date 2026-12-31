import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_COMBINATIONS,
  NOTIFICATION_EVENT_TYPES,
} from '@app/notifications';
import type { NotificationPreferenceSetting } from '@app/notifications';
import { readBody, validationFailed } from '../../rbac/request-input';
import type { Fields, Issues } from '../../rbac/request-input';

/** Sin repetidos no caben más: una lista mayor es siempre inválida. */
export const MAX_PREFERENCE_ITEMS = NOTIFICATION_COMBINATIONS.length;

const ITEM_PROPERTIES = ['eventType', 'channel', 'allowed'];

/**
 * Cuerpo de `PUT /notification-preferences`. Lanza un único `VALIDATION_FAILED`
 * con todos los errores. Los de un elemento llevan `field: 'items'`, su `index`
 * y, si procede, la propiedad.
 */
export function parsePreferences(
  body: unknown,
): readonly NotificationPreferenceSetting[] {
  const issues: Issues = [];
  const { items } = readBody(body, ['items'], issues);
  const settings = readItems(items, issues);
  if (issues.length > 0) throw validationFailed(issues);
  return settings;
}

function readItems(
  items: unknown,
  issues: Issues,
): NotificationPreferenceSetting[] {
  const reject = (issue: string) => {
    issues.push({ field: 'items', issue });
    return [];
  };
  if (items === undefined) return reject('required');
  if (!Array.isArray(items)) return reject('invalid_type');
  if (items.length === 0) return reject('blank');
  // Sin mirar los elementos: así `details` no crece con la petición.
  if (items.length > MAX_PREFERENCE_ITEMS) return reject('too_long');

  const settings: NotificationPreferenceSetting[] = [];
  items.forEach((item: unknown, index) => {
    const setting = readItem(item, index, issues);
    if (!setting) return;
    const repeated = settings.some(
      ({ eventType, channel }) =>
        eventType === setting.eventType && channel === setting.channel,
    );
    if (repeated) issues.push({ field: 'items', issue: 'duplicate', index });
    settings.push(setting);
  });
  return settings;
}

/** `undefined` si el elemento no es válido; el motivo queda en `issues`. */
function readItem(
  item: unknown,
  index: number,
  issues: Issues,
): NotificationPreferenceSetting | undefined {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    issues.push({ field: 'items', issue: 'invalid_type', index });
    return undefined;
  }
  const reject = (property: string, issue: string) => {
    issues.push({ field: 'items', issue, index, property });
    return undefined;
  };
  for (const property of Object.keys(item)) {
    if (!ITEM_PROPERTIES.includes(property)) reject(property, 'unknown_field');
  }
  const { eventType, channel, allowed } = item as Fields;
  const oneOf = <T extends string>(
    property: string,
    value: unknown,
    known: readonly T[],
  ): T | undefined => {
    if (value === undefined) return reject(property, 'required');
    if (typeof value !== 'string') return reject(property, 'invalid_type');
    return (
      known.find((candidate) => candidate === value) ??
      reject(property, 'invalid')
    );
  };
  const knownEvent = oneOf('eventType', eventType, NOTIFICATION_EVENT_TYPES);
  const knownChannel = oneOf('channel', channel, NOTIFICATION_CHANNELS);
  if (typeof allowed !== 'boolean') {
    return reject(
      'allowed',
      allowed === undefined ? 'required' : 'invalid_type',
    );
  }
  return knownEvent && knownChannel
    ? { eventType: knownEvent, channel: knownChannel, allowed }
    : undefined;
}
