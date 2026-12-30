import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JsonLogger, logLevelsFor } from '@app/common';
import { apiConfigSchema, loadConfig, loadEnvFile } from '@app/config';
import { ApiModule } from './api.module';
import { configureHttpApp } from './http-app';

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
  configureHttpApp(app, config, logger);
  app.enableShutdownHooks();
  await app.listen(config.API_PORT);
}

bootstrap().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  logger.fatal({ msg: 'No se pudo iniciar api', reason }, 'Bootstrap');
  process.exitCode = 1;
});
