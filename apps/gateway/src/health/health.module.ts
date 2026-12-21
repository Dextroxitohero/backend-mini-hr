import { Logger, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { HealthController } from './health.controller';
import { HttpApiReadinessClient } from './http-api-readiness.client';
import { API_READINESS_CLIENT } from './readiness.types';
import type { ApiReadinessClient } from './readiness.types';

export interface GatewayHealthOptions {
  /** `API_INTERNAL_URL`. */
  readonly apiInternalUrl: string;
  /** `GATEWAY_READINESS_TIMEOUT_MS`. */
  readonly timeoutMs: number;
}

/** `GET /health` y `GET /ready` del Gateway (BE-01-015). */
@Module({})
export class HealthModule {
  static forRoot(options: GatewayHealthOptions): DynamicModule {
    return HealthModule.withClient(
      new HttpApiReadinessClient({
        ...options,
        logger: new Logger('Readiness'),
      }),
    );
  }

  /** Cliente arbitrario (pruebas). */
  static withClient(client: ApiReadinessClient): DynamicModule {
    return {
      module: HealthModule,
      controllers: [HealthController],
      providers: [{ provide: API_READINESS_CLIENT, useValue: client }],
    };
  }
}
