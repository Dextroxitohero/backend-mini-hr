import { EmailSendError } from './email-send-error';
import type { EmailQuota } from './email-send-error';
import {
  EmailMessage,
  EmailSender,
  EmailSendResult,
  assertSendable,
} from './email-sender';
import { RESEND_PROVIDER } from './resend-events';

const RESEND_EMAILS_URL = 'https://api.resend.com/emails';

/** Por debajo del cierre del Worker (8 s), para que un envío en curso termine. */
export const DEFAULT_SEND_TIMEOUT_MS = 5_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ResendEmailSenderOptions {
  readonly apiKey: string;
  readonly from: string;
  /** Sin default: así ninguna prueba llama a la red por descuido. */
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
}

/** Adaptador de Resend por su API HTTP (`POST /emails`), sin SDK. */
export class ResendEmailSender extends EmailSender {
  readonly provider = RESEND_PROVIDER;
  // `#`: ni `JSON.stringify` ni `util.inspect` muestran la clave.
  readonly #apiKey: string;
  private readonly from: string;
  private readonly fetch: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: ResendEmailSenderOptions) {
    super();
    this.#apiKey = options.apiKey;
    this.from = options.from;
    this.fetch = options.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    assertSendable(message);

    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    // El plazo cubre también la lectura del cuerpo.
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new EmailSendError('timeout'));
        controller.abort();
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([
        this.request(message, controller.signal),
        deadline,
      ]);
    } catch (error) {
      if (error instanceof EmailSendError) throw error;
      throw new EmailSendError('network', { reason: systemErrorCode(error) });
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(
    message: EmailMessage,
    signal: AbortSignal,
  ): Promise<EmailSendResult> {
    const response = await this.fetch.call(undefined, RESEND_EMAILS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.#apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': message.idempotencyKey,
        'User-Agent': 'mini-hr-worker',
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
      // Una redirección reenviaría el correo completo a otro destino.
      redirect: 'manual',
      signal,
    });

    const { status } = response;
    if (!response.ok) {
      // Si el cuerpo del error no se puede leer, basta con el estado.
      const body = await response.text().catch(() => '');
      throw errorFromResponse(status, stringField(body, 'name'));
    }
    const id = stringField(await response.text(), 'id');
    // Quizá se envió, pero reintentar es seguro: con la misma clave, Resend
    // devuelve la respuesta original sin enviar otra vez (24 h).
    if (!id) throw new EmailSendError('invalid_response', { status });
    return { providerMessageId: id, simulated: false };
  }
}

const QUOTAS = new Map<string | undefined, EmailQuota>([
  ['daily_quota_exceeded', 'daily'],
  ['monthly_quota_exceeded', 'monthly'],
]);

/** `providerName` solo decide la clasificación; nunca llega al mensaje. */
function errorFromResponse(
  status: number,
  providerName: string | undefined,
): EmailSendError {
  if (status === 408) return new EmailSendError('timeout', { status });
  if (status === 429) {
    const quota = QUOTAS.get(providerName);
    return quota
      ? new EmailSendError('quota_exceeded', { status, quota })
      : new EmailSendError('rate_limited', { status });
  }
  if (status >= 500) {
    return new EmailSendError('provider_unavailable', { status });
  }
  // El intento anterior (p. ej. tras un timeout) sigue en curso en Resend.
  if (status === 409 && providerName === 'concurrent_idempotent_requests') {
    return new EmailSendError('in_progress', { status });
  }
  // Clave inválida o suspendida, dominio sin verificar, URL o método erróneos.
  if (status < 400 || [401, 403, 404, 405].includes(status)) {
    return new EmailSendError('configuration', { status });
  }
  return new EmailSendError('rejected', { status });
}

/** Campo de texto no vacío de un objeto JSON; `undefined` si no es JSON o falta. */
function stringField(body: string, field: string): string | undefined {
  try {
    const value = (JSON.parse(body) as Record<string, unknown> | null)?.[field];
    return typeof value === 'string' && value !== '' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** `code` del error o de su `cause` (así lo da `fetch`), si es un identificador. */
function systemErrorCode(error: unknown): string | undefined {
  for (const source of [error, (error as Error | undefined)?.cause]) {
    const code = (source as NodeJS.ErrnoException | undefined)?.code;
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(code)) {
      return code;
    }
  }
  return undefined;
}
