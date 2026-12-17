import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { resolvePort } from '@app/config';
import { ApiModule } from './api.module';

const DEV_PORT = 3001;

async function bootstrap(): Promise<void> {
  const port = resolvePort(process.env.API_PORT, DEV_PORT, 'API_PORT');
  const app = await NestFactory.create(ApiModule);
  app.enableShutdownHooks();
  await app.listen(port);
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  new Logger('Bootstrap').error(`No se pudo iniciar api: ${message}`);
  process.exitCode = 1;
});
