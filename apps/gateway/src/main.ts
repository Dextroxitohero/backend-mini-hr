import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { resolvePort } from '@app/config';
import { GatewayModule } from './gateway.module';

const DEV_PORT = 3000;

async function bootstrap(): Promise<void> {
  const port = resolvePort(process.env.GATEWAY_PORT, DEV_PORT, 'GATEWAY_PORT');
  const app = await NestFactory.create(GatewayModule);
  app.enableShutdownHooks();
  await app.listen(port);
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  new Logger('Bootstrap').error(`No se pudo iniciar gateway: ${message}`);
  process.exitCode = 1;
});
