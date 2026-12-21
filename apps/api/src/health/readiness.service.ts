import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  API_READINESS_CHECKS,
  READINESS_PROBES,
  READINESS_TIMEOUT_MS,
} from './dependency-probe';
import type {
  ApiReadinessBody,
  ApiReadinessCheck,
  CheckState,
  ReadinessProbes,
} from './dependency-probe';
import { runProbe } from './run-probe';

/**
 * Readiness de la API interna: comprueba PostgreSQL y Redis en paralelo, cada
 * uno con su timeout. Sin caché: cada llamada consulta las dependencias.
 */
@Injectable()
export class ReadinessService {
  private readonly logger = new Logger('Readiness');

  constructor(
    @Inject(READINESS_PROBES) private readonly probes: ReadinessProbes,
    @Inject(READINESS_TIMEOUT_MS) private readonly timeoutMs: number,
  ) {}

  async check(): Promise<ApiReadinessBody> {
    const states = await Promise.all(
      API_READINESS_CHECKS.map((name) =>
        runProbe(this.probes[name], this.timeoutMs, (reason) =>
          this.logger.warn({
            msg: 'dependency check failed',
            check: name,
            reason,
          }),
        ),
      ),
    );
    const checks = Object.fromEntries(
      API_READINESS_CHECKS.map((name, i) => [name, states[i]]),
    ) as Record<ApiReadinessCheck, CheckState>;
    return {
      status: states.every((s) => s === 'up') ? 'ready' : 'not_ready',
      checks,
    };
  }
}
