import { NestFactory } from '@nestjs/core';
import { JsonLogger, logLevelsFor } from '@app/common';
import { loadConfig, loadEnvFile, workerConfigSchema } from '@app/config';
import { armShutdownDeadline } from './shutdown-deadline';
import { WorkerModule } from './worker.module';

const logger = new JsonLogger({ service: 'worker' });

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // Fail-fast: configuración inválida o secreto ausente impide arrancar.
  const config = loadConfig(workerConfigSchema);
  logger.setLogLevels(logLevelsFor(config.NODE_ENV));

  const app = await NestFactory.createApplicationContext(
    WorkerModule.register(config),
    { logger },
  );
  app.enableShutdownHooks();
  // Con Redis caído el cierre de BullMQ no termina: tiempo máximo.
  armShutdownDeadline({
    timeoutMs: config.WORKER_SHUTDOWN_TIMEOUT_MS,
    logger,
  });
  await app.init();
}

bootstrap().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  logger.fatal({ msg: 'No se pudo iniciar worker', reason }, 'Bootstrap');
  process.exitCode = 1;
});
