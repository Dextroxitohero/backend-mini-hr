import { NestFactory } from '@nestjs/core';
import {
  HttpErrorFilter,
  JsonLogger,
  logLevelsFor,
  requestContextMiddleware,
} from '@app/common';
import { gatewayConfigSchema, loadConfig, loadEnvFile } from '@app/config';
import { GatewayModule } from './gateway.module';

// Logs JSON desde el arranque; los niveles se ajustan al ambiente tras
// validar la configuración.
const logger = new JsonLogger({ service: 'gateway' });

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // Fail-fast: configuración inválida o secreto ausente impide arrancar.
  const config = loadConfig(gatewayConfigSchema);
  logger.setLogLevels(logLevelsFor(config.NODE_ENV));

  const app = await NestFactory.create(GatewayModule, { logger });
  // Antes que cualquier otra capa: X-Request-Id y contexto para los logs.
  app.use(requestContextMiddleware(logger));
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
