import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  HttpErrorFilter,
  ignoreCacheConditionals,
  requestContextMiddleware,
} from '@app/common';
import type { ApiConfig } from '@app/config';
import { useEmailWebhookRawBody } from './modules/notifications';
import { applyApiVersioning, setupOpenApi } from './openapi';

/**
 * Configuración HTTP de la API interna, compartida por `main.ts` y las
 * pruebas. El orden de las capas importa. Llamar antes de `init()`/`listen()`.
 */
export function configureHttpApp(
  app: NestExpressApplication,
  config: Pick<ApiConfig, 'NODE_ENV'>,
  logger: LoggerService,
): void {
  // Sin huella del framework en las respuestas (hallazgo INFO de QA BE-01-005).
  app.disable('x-powered-by');
  // Sin ETag ni 304 (contracts/API.md §5.1).
  app.disable('etag');
  // Antes que cualquier otra capa: X-Request-Id y contexto para los logs.
  app.use(requestContextMiddleware(logger));
  app.use(ignoreCacheConditionals);
  // Antes que el parser JSON de Nest, que se monta en `init()`: la firma del
  // webhook se comprueba sobre los bytes recibidos (BE-07-005).
  useEmailWebhookRawBody(app);
  // Rutas de negocio bajo /api/v1; /health, /ready y el webhook, sin versión.
  applyApiVersioning(app);
  // GET /api/v1/openapi.json solo fuera de producción (D-API-3).
  setupOpenApi(app, config.NODE_ENV);
  // Toda respuesta 4xx/5xx usa el envelope de error del contrato.
  app.useGlobalFilters(new HttpErrorFilter(logger));
}
