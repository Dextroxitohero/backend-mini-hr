// Envío de correo por un puerto desacoplado del proveedor (BE-07-001), su cola
// (BE-07-002) y sus plantillas (BE-07-003).
export { EmailSender } from './email-sender';
export type { EmailMessage, EmailSendResult } from './email-sender';
export { EmailSendError } from './email-send-error';
export type {
  EmailQuota,
  EmailSendErrorCode,
  EmailSendErrorDetails,
  EmailSendErrorKind,
} from './email-send-error';
export {
  emailMessageKey,
  isEmailJobExpired,
  parseEmailJob,
  withoutDeliveredEmail,
  withoutEmailSecrets,
} from './email-job';
export type { EmailJobPayload, EmailJobRequest } from './email-job';
export {
  EMAIL_JOB_NAME,
  EMAIL_QUEUE,
  EMAIL_WORKER_HEARTBEAT,
  EmailJobQueue,
  EmailQueueProducer,
  MAX_EMAIL_TTL_MS,
  discardEmailJob,
  emailJobOptions,
} from './email-queue';
export type {
  EmailProducerOptions,
  EmailRetryPolicy,
  StoredEmailJob,
} from './email-queue';
export { EmailTemplateRenderer } from './email-template-renderer';
export type {
  EmailTemplateRequest,
  RenderedEmail,
} from './email-template-renderer';
export {
  CodeTemplateRenderer,
  EMAIL_TEMPLATE_VERSIONS,
} from './email-templates';
export type { EmailTemplateCode } from './email-templates';
export { maskEmail } from './mask-email';
export { NullEmailSender } from './null-email-sender';
export {
  DEFAULT_SEND_TIMEOUT_MS,
  ResendEmailSender,
} from './resend-email-sender';
export type {
  FetchLike,
  ResendEmailSenderOptions,
} from './resend-email-sender';
// Registro de mensajes, envío y reintento (BE-07-004).
export {
  MESSAGE_STATUSES,
  MessageRepository,
  MessageStatusWriter,
  ProviderMessageLocator,
  toAttempted,
  toDelivered,
  toFailed,
  toSent,
  toUndelivered,
} from './messages';
export type {
  MessageChanges,
  MessageDelivery,
  MessageFailureReason,
  MessageListQuery,
  MessagePosition,
  MessageStatus,
  MessageTransition,
  NotificationMessageRecord,
} from './messages';
export { NotificationSender } from './notification-sender';
export type {
  NotificationOutcome,
  NotificationRequest,
} from './notification-sender';
// Avisos de entrega del proveedor (BE-07-005).
export { ProcessedEventStore } from './processed-events';
export { WebhookSignatureVerifier } from './webhook-signature';
export type {
  SignatureResult,
  SignedRequest,
  VerifiedEvent,
} from './webhook-signature';
export { RESEND_PROVIDER, parseResendEvent } from './resend-events';
export type { DeliveryEvent, DeliveryOutcome } from './resend-events';
// Preferencias por tipo de evento (BE-07-006).
export {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_COMBINATIONS,
  NOTIFICATION_EVENTS,
  NOTIFICATION_EVENT_TYPES,
  isCriticalEvent,
} from './event-catalog';
export type {
  NotificationChannel,
  NotificationCombination,
  NotificationEventType,
} from './event-catalog';
export {
  NotificationDeliveryPolicy,
  NotificationPreferenceRepository,
  resolvePreferences,
} from './preferences';
export type {
  NotificationPreference,
  NotificationPreferenceRecord,
  SavedPreferences,
  NotificationPreferenceSetting,
} from './preferences';
