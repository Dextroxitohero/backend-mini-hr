import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  HttpErrorFilter,
  ignoreCacheConditionals,
  requestContextMiddleware,
} from '@app/common';
import type { GatewayConfig } from '@app/config';
import { openApiGuard } from './openapi/openapi-guard';
import { createApiProxy } from './proxy/api-proxy';
import { unusedBodyDiscarder } from './proxy/discard-body';
import { webhookRateLimit } from './proxy/webhook-rate-limit';

/**
 * Configuración HTTP del Gateway, compartida por `main.ts` y las pruebas. El
 * orden de las capas importa. La app se crea con `bodyParser: false`. Llamar
 * antes de `init()`/`listen()`.
 */
export function configureHttpApp(
  app: NestExpressApplication,
  config: Pick<
    GatewayConfig,
    | 'NODE_ENV'
    | 'API_INTERNAL_URL'
    | 'GATEWAY_PROXY_TIMEOUT_MS'
    | 'GATEWAY_MAX_BODY_BYTES'
    | 'GATEWAY_TRUSTED_PROXY_HOPS'
    | 'GATEWAY_WEBHOOK_RATE_LIMIT'
  >,
  logger: LoggerService,
): void {
  app.disable('x-powered-by');
  // Sin ETag ni 304 (contracts/API.md §5.1).
  app.disable('etag');
  // Solo se confía en X-Forwarded-For de los saltos declarados (0 = ninguno).
  app.set('trust proxy', config.GATEWAY_TRUSTED_PROXY_HOPS);

  // Antes que cualquier otra capa: X-Request-Id y contexto para los logs.
  app.use(requestContextMiddleware(logger));
  app.use(ignoreCacheConditionals);
  // /api/v1/openapi.json lo sirve la API interna vía el proxy; en producción
  // el Gateway lo corta antes de reenviarlo (BE-01-005, D-API-3).
  app.use(openApiGuard(config.NODE_ENV, config.GATEWAY_MAX_BODY_BYTES));
  // Antes del proxy: un webhook por encima del límite no llega a la API.
  app.use(
    webhookRateLimit({
      perMinute: config.GATEWAY_WEBHOOK_RATE_LIMIT,
      maxBodyBytes: config.GATEWAY_MAX_BODY_BYTES,
    }),
  );
  // /api/v1/* (BE-01-003) y los webhooks declarados (BE-07-005) -> API interna.
  // El resto sigue a Nest.
  app.use(
    createApiProxy({
      target: config.API_INTERNAL_URL,
      timeoutMs: config.GATEWAY_PROXY_TIMEOUT_MS,
      maxBodyBytes: config.GATEWAY_MAX_BODY_BYTES,
      logger,
    }),
  );
  // Solo llega lo que el proxy no reenvía: su cuerpo no se usa y se descarta
  // con el mismo tope.
  app.use(unusedBodyDiscarder(config.GATEWAY_MAX_BODY_BYTES));
  // Toda respuesta 4xx/5xx usa el envelope de error del contrato.
  app.useGlobalFilters(new HttpErrorFilter(logger));
}
