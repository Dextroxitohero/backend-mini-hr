import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  HttpErrorFilter,
  JsonLogger,
  logLevelsFor,
  requestContextMiddleware,
} from '@app/common';
import { apiConfigSchema, loadConfig, loadEnvFile } from '@app/config';
import { ApiModule } from './api.module';
import { applyApiVersioning, setupOpenApi } from './openapi';

// Logs JSON desde el arranque; los niveles se ajustan al ambiente tras
// validar la configuración.
const logger = new JsonLogger({ service: 'api' });

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // Fail-fast: configuración inválida o secreto ausente impide arrancar.
  const config = loadConfig(apiConfigSchema);
  logger.setLogLevels(logLevelsFor(config.NODE_ENV));

  const app = await NestFactory.create<NestExpressApplication>(
    ApiModule.forRoot(config),
    { logger },
  );
  // Sin huella del framework en las respuestas (hallazgo INFO de QA BE-01-005).
  app.disable('x-powered-by');
  // Antes que cualquier otra capa: X-Request-Id y contexto para los logs.
  app.use(requestContextMiddleware(logger));
  // Rutas de negocio bajo /api/v1; /health y /ready sin versión (BE-01-005).
  applyApiVersioning(app);
  // GET /api/v1/openapi.json solo fuera de producción (D-API-3).
  setupOpenApi(app, config.NODE_ENV);
  // Toda respuesta 4xx/5xx usa el envelope de error del contrato.
  app.useGlobalFilters(new HttpErrorFilter(logger));
  app.enableShutdownHooks();
  await app.listen(config.API_PORT);
}

bootstrap().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  logger.fatal({ msg: 'No se pudo iniciar api', reason }, 'Bootstrap');
  process.exitCode = 1;
});
