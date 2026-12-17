import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { gatewayConfigSchema, loadConfig, loadEnvFile } from '@app/config';
import { GatewayModule } from './gateway.module';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  // Fail-fast: configuración inválida o secreto ausente impide arrancar.
  const config = loadConfig(gatewayConfigSchema);
  const app = await NestFactory.create(GatewayModule);
  app.enableShutdownHooks();
  await app.listen(config.GATEWAY_PORT);
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  new Logger('Bootstrap').error(`No se pudo iniciar gateway: ${message}`);
  process.exitCode = 1;
});
