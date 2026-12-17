import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { apiConfigSchema, loadConfig, loadEnvFile } from '@app/config';
import { ApiModule } from './api.module';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // Fail-fast: configuración inválida o secreto ausente impide arrancar.
  const config = loadConfig(apiConfigSchema);
  const app = await NestFactory.create(ApiModule);
  app.enableShutdownHooks();
  await app.listen(config.API_PORT);
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  new Logger('Bootstrap').error(`No se pudo iniciar api: ${message}`);
  process.exitCode = 1;
});
