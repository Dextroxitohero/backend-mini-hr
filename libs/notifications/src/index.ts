// Envío de correo por un puerto desacoplado del proveedor (BE-07-001).
export { EmailSender } from './email-sender';
export type { EmailMessage, EmailSendResult } from './email-sender';
export { EmailSendError } from './email-send-error';
export type {
  EmailSendErrorCode,
  EmailSendErrorDetails,
  EmailSendErrorKind,
} from './email-send-error';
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
