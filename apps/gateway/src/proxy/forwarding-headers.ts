import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';

/**
 * Prefijo de cabeceras internas de confianza (p. ej. identidad resuelta por el
 * Gateway tras autenticar, 02-auth). Solo el Gateway puede emitirlas: cualquier
 * cabecera con este prefijo que llegue del cliente se descarta.
 */
export const INTERNAL_HEADER_PREFIX = 'x-mini-hr-';

/** Cabeceras de conexión entre saltos (RFC 9110 §7.6.1): nunca se reenvían. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Cabeceras de origen del cliente que el Gateway reescribe por su cuenta. */
const CLIENT_FORWARDING = new Set([
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-forwarded-prefix',
  'x-real-ip',
  'x-client-ip',
  'host',
]);

/** Cabeceras de la API interna que no deben llegar al cliente. */
const RESPONSE_BLOCKLIST = new Set(['x-powered-by', 'server', 'etag']);

/** Cabeceras nombradas en `Connection: a, b` también son de salto. */
function connectionListed(headers: IncomingHttpHeaders): Set<string> {
  const value = headers.connection;
  if (!value) return new Set();
  return new Set(
    value
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

export interface ForwardingContext {
  readonly requestId: string;
  /** IP del cliente según `trust proxy` de Express. */
  readonly clientIp: string | undefined;
  /** Protocolo visto por el Gateway (`http`/`https`). */
  readonly protocol: string;
  /** Host público solicitado por el cliente. */
  readonly host: string | undefined;
}

/**
 * Cabeceras que el Gateway envía a la API interna:
 * - quita hop-by-hop, las listadas en `Connection`, `x-mini-hr-*` y las de
 *   reenvío enviadas por el cliente (no son de confianza);
 * - agrega `X-Forwarded-*` propias y el `X-Request-Id` normalizado.
 */
export function buildUpstreamHeaders(
  incoming: IncomingHttpHeaders,
  context: ForwardingContext,
): OutgoingHttpHeaders {
  const dropped = connectionListed(incoming);
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    const key = name.toLowerCase();
    if (
      value === undefined ||
      HOP_BY_HOP.has(key) ||
      dropped.has(key) ||
      CLIENT_FORWARDING.has(key) ||
      key.startsWith(INTERNAL_HEADER_PREFIX) ||
      key === 'x-request-id'
    ) {
      continue;
    }
    out[key] = value;
  }
  out['x-request-id'] = context.requestId;
  if (context.clientIp) out['x-forwarded-for'] = context.clientIp;
  out['x-forwarded-proto'] = context.protocol;
  if (context.host) out['x-forwarded-host'] = context.host;
  return out;
}

/**
 * Cabeceras que el Gateway devuelve al cliente desde la API interna: sin
 * hop-by-hop, sin `x-mini-hr-*`, sin `X-Powered-By`/`Server`/`ETag`, y con
 * el `X-Request-Id` del Gateway.
 */
export function buildClientResponseHeaders(
  upstream: IncomingHttpHeaders,
  requestId: string,
): OutgoingHttpHeaders {
  const dropped = connectionListed(upstream);
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(upstream)) {
    const key = name.toLowerCase();
    if (
      value === undefined ||
      HOP_BY_HOP.has(key) ||
      dropped.has(key) ||
      RESPONSE_BLOCKLIST.has(key) ||
      key.startsWith(INTERNAL_HEADER_PREFIX) ||
      key === 'x-request-id'
    ) {
      continue;
    }
    out[key] = value;
  }
  out['x-request-id'] = requestId;
  return out;
}
