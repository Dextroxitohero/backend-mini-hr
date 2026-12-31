import { EmailSendError } from './email-send-error';

export interface EmailTemplateRequest {
  readonly template: string;
  readonly templateVersion: number;
  /** Variables y secretos del job, ya juntos. */
  readonly variables: Readonly<Record<string, string>>;
}

export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

/**
 * Puerto de plantillas; también es el token de Nest. El render es puro: la
 * misma petición da siempre el mismo correo, porque los reintentos repiten la
 * clave idempotente y Resend rechaza la misma clave con otro contenido.
 */
export abstract class EmailTemplateRenderer {
  abstract render(request: EmailTemplateRequest): RenderedEmail;
}

/** Hasta BE-07-003 no hay plantillas: todo job falla sin reintentos. */
export class UnavailableTemplateRenderer extends EmailTemplateRenderer {
  render(): RenderedEmail {
    throw new EmailSendError('template_unavailable');
  }
}
