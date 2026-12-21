import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  HttpErrorFilter,
  JsonLogger,
  logLevelsFor,
  requestContextMiddleware,
} from '@app/common';
import { gatewayConfigSchema, loadConfig, loadEnvFile } from '@app/config';
import { GatewayModule } from './gateway.module';
import { openApiGuard } from './openapi/openapi-guard';
import { createApiProxy } from './proxy/api-proxy';

// Logs JSON desde el arranque; los niveles se ajustan al ambiente tras
// validar la configuración.
const logger = new JsonLogger({ service: 'gateway' });

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // Fail-fast: configuración inválida o secreto ausente impide arrancar.
  const config = loadConfig(gatewayConfigSchema);
  logger.setLogLevels(logLevelsFor(config.NODE_ENV));

  // Sin body parser: el Gateway reenvía el cuerpo en streaming a la API
  // interna, que es quien lo parsea y valida.
  const app = await NestFactory.create<NestExpressApplication>(
    GatewayModule.forRoot(config),
    {
      logger,
      bodyParser: false,
    },
  );
  app.disable('x-powered-by');
  // Solo se confía en X-Forwarded-For de los saltos declarados (0 = ninguno).
  app.set('trust proxy', config.GATEWAY_TRUSTED_PROXY_HOPS);

  // Antes que cualquier otra capa: X-Request-Id y contexto para los logs.
  app.use(requestContextMiddleware(logger));
  // /api/v1/openapi.json lo sirve la API interna vía el proxy; en producción
  // el Gateway lo corta antes de reenviarlo (BE-01-005, D-API-3).
  app.use(openApiGuard(config.NODE_ENV));
  // /api/v1/* -> API interna (BE-01-003). El resto sigue a Nest.
  app.use(
    createApiProxy({
      target: config.API_INTERNAL_URL,
      timeoutMs: config.GATEWAY_PROXY_TIMEOUT_MS,
      maxBodyBytes: config.GATEWAY_MAX_BODY_BYTES,
      logger,
    }),
  );
  // Toda respuesta 4xx/5xx usa el envelope de error del contrato.
  app.useGlobalFilters(new HttpErrorFilter(logger));
  app.enableShutdownHooks();
  await app.listen(config.GATEWAY_PORT);
}

bootstrap().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  logger.fatal({ msg: 'No se pudo iniciar gateway', reason }, 'Bootstrap');
  process.exitCode = 1;
});
