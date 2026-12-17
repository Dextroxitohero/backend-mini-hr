import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig, loadEnvFile, workerConfigSchema } from '@app/config';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // Fail-fast: configuración inválida o secreto ausente impide arrancar.
  const config = loadConfig(workerConfigSchema);
  const app = await NestFactory.createApplicationContext(
    WorkerModule.register(config),
  );
  app.enableShutdownHooks();
  await app.init();
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  new Logger('Bootstrap').error(`No se pudo iniciar worker: ${message}`);
  process.exitCode = 1;
});
