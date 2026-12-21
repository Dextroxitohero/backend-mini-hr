import type { LoggerService } from '@nestjs/common';
import { ALL_DOWN } from './readiness.types';
import type {
  ApiReadinessClient,
  CheckState,
  GatewayChecks,
} from './readiness.types';

export type FetchFn = (url: URL, init: RequestInit) => Promise<Response>;

export interface HttpApiReadinessClientOptions {
  /** `API_INTERNAL_URL` validada por `@app/config` (no se registra). */
  readonly apiInternalUrl: string;
  /** `GATEWAY_READINESS_TIMEOUT_MS`: cubre conexión, respuesta y cuerpo. */
  readonly timeoutMs: number;
  /** Con el contexto ya fijado (p. ej. `new Logger('Readiness')`). */
  readonly logger: LoggerService;
  /** Inyectable para pruebas; por defecto `fetch` de Node. */
  readonly fetch?: FetchFn;
}

/** Motivo genérico registrado al fallar (sin URL, host ni mensaje original). */
type Failure = 'timeout' | 'unreachable' | 'unexpected_status' | 'invalid_body';

const isState = (value: unknown): value is CheckState =>
  value === 'up' || value === 'down';

/**
 * Consulta `GET <API_INTERNAL_URL>/ready` de la API interna (sin `/api/v1`,
 * BE-01-005) y traduce su resultado a las comprobaciones del Gateway.
 *
 * - 200 o 503 con cuerpo válido → `api: up` y los `database`/`redis` que
 *   informa la API (solo se copian los valores `up`/`down`, nunca el cuerpo).
 * - Timeout, error de red, otro estado o cuerpo inválido → todo `down`.
 */
export class HttpApiReadinessClient implements ApiReadinessClient {
  private readonly url: URL;
  private readonly fetchFn: FetchFn;

  constructor(private readonly options: HttpApiReadinessClientOptions) {
    const base = new URL(options.apiInternalUrl);
    const basePath = base.pathname.replace(/\/$/, '');
    this.url = new URL(`${basePath}/ready`, base);
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
  }

  async check(requestId: string | undefined): Promise<GatewayChecks> {
    const signal = AbortSignal.timeout(this.options.timeoutMs);
    let failure: Failure;
    try {
      const response = await this.fetchFn(this.url, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          ...(requestId ? { 'x-request-id': requestId } : {}),
        },
        redirect: 'manual',
        signal,
      });
      if (response.status !== 200 && response.status !== 503) {
        await response.body?.cancel();
        failure = 'unexpected_status';
      } else {
        const checks = parseChecks(await response.json());
        if (checks) return { api: 'up', ...checks };
        failure = 'invalid_body';
      }
    } catch {
      failure = signal.aborted ? 'timeout' : 'unreachable';
    }
    this.options.logger.warn({
      msg: 'api readiness check failed',
      check: 'api',
      reason: failure,
    });
    return ALL_DOWN;
  }
}

function parseChecks(
  body: unknown,
): { database: CheckState; redis: CheckState } | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const checks = (body as { checks?: unknown }).checks;
  if (typeof checks !== 'object' || checks === null) return undefined;
  const { database, redis } = checks as Record<string, unknown>;
  if (!isState(database) || !isState(redis)) return undefined;
  return { database, redis };
}
