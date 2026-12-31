/**
 * Catálogo de tipos de evento (contracts/API.md §12.1). Única fuente de qué es
 * crítico: el cliente lo recibe en la respuesta y nunca lo deduce. Un tipo
 * crítico es de seguridad y no se puede desactivar.
 */
export const NOTIFICATION_EVENTS = {
  otp: { critical: true },
  'password-recovery': { critical: true },
  invitation: { critical: false },
  welcome: { critical: false },
} as const satisfies Record<string, { critical: boolean }>;

export type NotificationEventType = keyof typeof NOTIFICATION_EVENTS;

export const NOTIFICATION_EVENT_TYPES = Object.keys(
  NOTIFICATION_EVENTS,
) as readonly NotificationEventType[];

export const NOTIFICATION_CHANNELS = ['email'] as const;

export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export interface NotificationCombination {
  readonly eventType: NotificationEventType;
  readonly channel: NotificationChannel;
}

/** Todas las combinaciones de evento y canal, en el orden de la respuesta. */
export const NOTIFICATION_COMBINATIONS: readonly NotificationCombination[] =
  NOTIFICATION_EVENT_TYPES.flatMap((eventType) =>
    NOTIFICATION_CHANNELS.map((channel) => ({ eventType, channel })),
  );

export const isCriticalEvent = (eventType: NotificationEventType): boolean =>
  NOTIFICATION_EVENTS[eventType].critical;
