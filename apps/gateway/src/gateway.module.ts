import { Module } from '@nestjs/common';

/**
 * Módulo raíz del Gateway REST (único punto de entrada del frontend).
 * Routing hacia la API interna: BE-01-003. Health/ready: BE-01-015.
 */
@Module({})
export class GatewayModule {}
