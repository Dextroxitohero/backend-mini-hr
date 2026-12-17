import { Module } from '@nestjs/common';

/**
 * Módulo raíz de la API interna. Cada módulo de dominio (P1+) vive en
 * `src/modules/<modulo>` y se importa aquí. No se expone directamente al
 * frontend: solo el Gateway la consume (ADR-002).
 */
@Module({})
export class ApiModule {}
