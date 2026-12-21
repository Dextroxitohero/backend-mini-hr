/** Estado de una comprobación (contracts/API.md §8). */
export type CheckState = 'up' | 'down';

/** Comprobaciones de `GET /ready` del Gateway: lista cerrada en v0 (§8). */
export interface GatewayChecks {
  readonly api: CheckState;
  readonly database: CheckState;
  readonly redis: CheckState;
}

/** Cuerpo exacto de `GET /ready` del Gateway (200 y 503, §8). */
export interface GatewayReadinessBody {
  readonly status: 'ready' | 'not_ready';
  readonly checks: GatewayChecks;
}

/** Puerto: estado de la API interna y de sus dependencias. Nunca rechaza. */
export interface ApiReadinessClient {
  check(requestId: string | undefined): Promise<GatewayChecks>;
}

export const API_READINESS_CLIENT = Symbol('API_READINESS_CLIENT');

/**
 * Si la API interna no responde a tiempo o responde algo inválido, no se
 * puede saber el estado de PostgreSQL ni de Redis: se informan `down`
 * (fail-closed) en lugar de inventar `up`.
 */
export const ALL_DOWN: GatewayChecks = Object.freeze({
  api: 'down',
  database: 'down',
  redis: 'down',
});

export function toReadinessBody(checks: GatewayChecks): GatewayReadinessBody {
  const ready =
    checks.api === 'up' && checks.database === 'up' && checks.redis === 'up';
  return { status: ready ? 'ready' : 'not_ready', checks };
}
