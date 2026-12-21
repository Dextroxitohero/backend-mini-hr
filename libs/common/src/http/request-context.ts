import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/** Cabecera de correlación (contracts/API.md §4). */
export const REQUEST_ID_HEADER = 'X-Request-Id';

const REQUEST_ID_FORMAT = /^[A-Za-z0-9._-]{1,128}$/;

/** Formato permitido: máx. 128 caracteres `[A-Za-z0-9._-]`. */
export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && REQUEST_ID_FORMAT.test(value);
}

/**
 * Usa el `X-Request-Id` recibido si cumple el formato; si falta, viene
 * repetido o es inválido, genera uno nuevo (UUID v4).
 */
export function resolveRequestId(
  incoming: string | string[] | undefined,
  generate: () => string = randomUUID,
): string {
  return isValidRequestId(incoming) ? incoming : generate();
}

export interface RequestContextStore {
  readonly requestId: string;
  /**
   * Tenant del contexto de servidor (nunca de cabeceras del cliente). Ausente
   * en peticiones HTTP hasta 03-tenants; `null` en jobs sin tenant.
   */
  readonly tenantId?: string | null;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

/** Contexto por petición (AsyncLocalStorage): disponible en logs y filtros. */
export const RequestContext = {
  run<T>(store: RequestContextStore, fn: () => T): T {
    return storage.run(store, fn);
  },
  current(): RequestContextStore | undefined {
    return storage.getStore();
  },
  requestId(): string | undefined {
    return storage.getStore()?.requestId;
  },
  tenantId(): string | null | undefined {
    return storage.getStore()?.tenantId;
  },
};
