/**
 * Puerto de comprobación de una dependencia crítica (PostgreSQL, Redis) para
 * `GET /ready` de la API interna (BE-01-015).
 *
 * Contrato de una implementación:
 * - resuelve si la dependencia responde; rechaza en cualquier otro caso;
 * - cuando `signal` se aborta (timeout), libera sus recursos (sockets,
 *   clientes) y rechaza; no debe dejar conexiones abiertas;
 * - no registra en logs URLs, hosts ni mensajes de error de la dependencia.
 */
export interface DependencyProbe {
  check(signal: AbortSignal): Promise<void>;
}

/** Estado de una comprobación (contracts/API.md §8). */
export type CheckState = 'up' | 'down';

/** Comprobaciones de la API interna: lista cerrada en v0. */
export const API_READINESS_CHECKS = ['database', 'redis'] as const;
export type ApiReadinessCheck = (typeof API_READINESS_CHECKS)[number];

export type ReadinessProbes = Readonly<
  Record<ApiReadinessCheck, DependencyProbe>
>;

/** Cuerpo de `GET /ready` de la API interna (contrato interno de BE). */
export interface ApiReadinessBody {
  readonly status: 'ready' | 'not_ready';
  readonly checks: Readonly<Record<ApiReadinessCheck, CheckState>>;
}

/** Motivo genérico de una comprobación fallida (lo único que se registra). */
export type ProbeFailure = 'timeout' | 'error';

/** Token de inyección de `ReadinessProbes`. */
export const READINESS_PROBES = Symbol('READINESS_PROBES');
/** Token de inyección del timeout por comprobación (ms). */
export const READINESS_TIMEOUT_MS = Symbol('READINESS_TIMEOUT_MS');
