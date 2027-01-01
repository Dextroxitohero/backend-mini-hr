import { createHmac, createSecretKey, timingSafeEqual } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

/**
 * Antigüedad o adelanto máximo de la firma. Es la tolerancia de las librerías de
 * Svix. Cada reintento del proveedor se firma con su propia hora.
 */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const SECRET_PREFIX = 'whsec_';
/** Sin `.`: es el separador del contenido firmado. */
const EVENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const TIMESTAMP = /^\d{1,12}$/;

/** Petición tal como llegó; nada de ella es de fiar todavía. */
export interface SignedRequest {
  /** Cabecera `svix-id`. */
  readonly id: string | undefined;
  /** Cabecera `svix-timestamp`, en segundos. */
  readonly timestamp: string | undefined;
  /** Cabecera `svix-signature`: firmas `v1,<base64>` separadas por espacios. */
  readonly signature: string | undefined;
  /** Bytes recibidos, sin decodificar ni parsear. */
  readonly body: Buffer;
}

export interface VerifiedEvent {
  readonly result: 'valid';
  /** Igual en todos los reintentos y repeticiones del mismo aviso. */
  readonly eventId: string;
}

export type SignatureResult =
  | VerifiedEvent
  /** Para el log; quien llama nunca sabe el motivo. */
  | { readonly result: 'missing' | 'expired' | 'mismatch' };

/** Comprueba la firma de Svix, que usa Resend: HMAC-SHA256 de `id.hora.cuerpo`. */
export class WebhookSignatureVerifier {
  // `#` y `KeyObject`: ni `JSON.stringify` ni `util.inspect` muestran la clave.
  readonly #key: KeyObject;

  /** `secret` ya validado por `@app/config` (`whsec_<base64>`). */
  constructor(secret: string) {
    this.#key = createSecretKey(
      Buffer.from(secret.slice(SECRET_PREFIX.length), 'base64'),
    );
  }

  verify(request: SignedRequest, now: Date = new Date()): SignatureResult {
    const { id, timestamp, signature, body } = request;
    if (
      !id ||
      !timestamp ||
      !signature ||
      !EVENT_ID.test(id) ||
      !TIMESTAMP.test(timestamp)
    ) {
      return { result: 'missing' };
    }
    const age = Math.floor(now.getTime() / 1000) - Number(timestamp);
    if (Math.abs(age) > SIGNATURE_TOLERANCE_SECONDS) {
      return { result: 'expired' };
    }

    const expected = Buffer.from(
      `v1,${createHmac('sha256', this.#key)
        .update(`${id}.${timestamp}.`)
        .update(body)
        .digest('base64')}`,
    );
    // Hay varias mientras se rota el secreto: basta con que una coincida.
    const valid = signature.split(' ').some((candidate) => {
      const received = Buffer.from(candidate);
      return (
        received.length === expected.length &&
        timingSafeEqual(received, expected)
      );
    });
    return valid ? { result: 'valid', eventId: id } : { result: 'mismatch' };
  }
}
