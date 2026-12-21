import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { GatewayConfig } from '@app/config';
import { HealthModule } from './health';

/**
 * Módulo raíz del Gateway REST (único punto de entrada del frontend).
 * Routing hacia la API interna: BE-01-003 (middleware en `main.ts`).
 */
@Module({})
export class GatewayModule {
  /** Recibe la configuración ya validada por `loadConfig` en `main.ts`. */
  static forRoot(
    config: Pick<
      GatewayConfig,
      'API_INTERNAL_URL' | 'GATEWAY_READINESS_TIMEOUT_MS'
    >,
  ): DynamicModule {
    return {
      module: GatewayModule,
      imports: [
        // GET /health y GET /ready, contracts/API.md §8 (BE-01-015).
        HealthModule.forRoot({
          apiInternalUrl: config.API_INTERNAL_URL,
          timeoutMs: config.GATEWAY_READINESS_TIMEOUT_MS,
        }),
      ],
    };
  }
}
