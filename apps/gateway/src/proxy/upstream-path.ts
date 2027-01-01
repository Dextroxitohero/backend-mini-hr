/** Prefijo versionado que el Gateway reenvía a la API interna (contracts/API.md §2). */
export const PROXIED_PREFIX = '/api/v1';

/**
 * Webhooks que el Gateway reenvía a la API interna (contracts/API.md §9), fuera
 * de `/api/v1`. Es una lista cerrada de rutas exactas: un webhook nuevo se añade
 * aquí, y cualquier otra ruta `/webhooks/*` responde 404 sin llegar a la API.
 */
export const PROXIED_WEBHOOKS: readonly string[] = ['/webhooks/email-provider'];

/** ¿Es un webhook declarado? Con la misma regla con la que se reenvía. */
export function isProxiedWebhook(originalUrl: string): boolean {
  return PROXIED_WEBHOOKS.includes(originalUrl.split('?')[0]);
}

export type UpstreamPath =
  | { readonly kind: 'not-proxied' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'proxied'; readonly pathAndQuery: string };

// Barras codificadas o invertidas permitirían que un segmento se interprete
// como otra ruta en la API interna.
const FORBIDDEN = /%2f|%5c|\\/i;

/**
 * Decide si una URL de petición se reenvía. Normaliza segmentos `.`/`..`
 * (incluidos `%2e`) y solo reenvía si el resultado sigue bajo `/api/v1`, de
 * modo que `/api/v1/../interno` no escape del prefijo. Un webhook se reenvía solo
 * si su ruta coincide tal cual, y sin la query: ninguno la usa.
 */
export function resolveUpstreamPath(originalUrl: string): UpstreamPath {
  const rawPath = originalUrl.split('?')[0] ?? '';
  if (isProxiedWebhook(originalUrl)) {
    return { kind: 'proxied', pathAndQuery: rawPath };
  }
  // Solo `/api/v1` exacto o `/api/v1/...` (no `/api/v1foo`).
  const afterPrefix = rawPath.charAt(PROXIED_PREFIX.length);
  if (
    !rawPath.startsWith(PROXIED_PREFIX) ||
    (afterPrefix !== '' && afterPrefix !== '/')
  ) {
    return { kind: 'not-proxied' };
  }
  if (FORBIDDEN.test(rawPath)) return { kind: 'invalid' };

  let parsed: URL;
  try {
    parsed = new URL(originalUrl, 'http://gateway.invalid');
  } catch {
    return { kind: 'invalid' };
  }
  const path = parsed.pathname;
  if (path !== PROXIED_PREFIX && !path.startsWith(`${PROXIED_PREFIX}/`)) {
    return { kind: 'invalid' };
  }
  return { kind: 'proxied', pathAndQuery: `${path}${parsed.search}` };
}
