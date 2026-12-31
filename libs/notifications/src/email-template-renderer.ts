export interface EmailTemplateRequest {
  readonly template: string;
  readonly templateVersion: number;
  readonly variables: Readonly<Record<string, string>>;
  /** Aparte de `variables`: un secreto entre ellas se rechaza. */
  readonly secrets: Readonly<Record<string, string>>;
}

/**
 * Puede llevar el OTP o el enlace con token: no se guarda ni se registra, solo
 * se entrega a `EmailSender`.
 */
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
