import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { READINESS_PROBES, READINESS_TIMEOUT_MS } from './dependency-probe';
import type { ReadinessProbes } from './dependency-probe';
import { HealthController } from './health.controller';
import { ReadinessService } from './readiness.service';
import { RedisPingProbe } from './redis-ping-probe';
import { tcpProbeFromUrl } from './tcp-probe';

const POSTGRES_DEFAULT_PORT = 5432;

export interface HealthModuleOptions {
  /** `DATABASE_URL` validada por `@app/config` (secreto: no se registra). */
  readonly databaseUrl: string;
  /** `REDIS_URL` validada por `@app/config` (secreto: no se registra). */
  readonly redisUrl: string;
  /** `API_READINESS_TIMEOUT_MS`. */
  readonly timeoutMs: number;
}

/** `/health` y `/ready` de la API interna (BE-01-015). */
@Module({})
export class HealthModule {
  /** Sondas reales: TCP a PostgreSQL y PING a Redis. */
  static forRoot(options: HealthModuleOptions): DynamicModule {
    return HealthModule.withProbes(
      {
        database: tcpProbeFromUrl(options.databaseUrl, POSTGRES_DEFAULT_PORT),
        redis: new RedisPingProbe(options.redisUrl),
      },
      options.timeoutMs,
    );
  }

  /** Sondas arbitrarias (pruebas o implementaciones futuras, p. ej. BE-01-006). */
  static withProbes(probes: ReadinessProbes, timeoutMs: number): DynamicModule {
    return {
      module: HealthModule,
      controllers: [HealthController],
      providers: [
        ReadinessService,
        { provide: READINESS_PROBES, useValue: probes },
        { provide: READINESS_TIMEOUT_MS, useValue: timeoutMs },
      ],
    };
  }
}
