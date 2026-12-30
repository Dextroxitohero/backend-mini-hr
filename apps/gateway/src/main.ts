import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JsonLogger, logLevelsFor } from '@app/common';
import { gatewayConfigSchema, loadConfig, loadEnvFile } from '@app/config';
import { GatewayModule } from './gateway.module';
import { configureHttpApp } from './http-app';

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
  configureHttpApp(app, config, logger);
  app.enableShutdownHooks();
  await app.listen(config.GATEWAY_PORT);
}

bootstrap().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  logger.fatal({ msg: 'No se pudo iniciar gateway', reason }, 'Bootstrap');
  process.exitCode = 1;
});
