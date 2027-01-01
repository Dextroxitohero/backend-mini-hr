import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { ApiConfig } from '@app/config';
import { HealthModule } from './health';
import { AUDIT_PERMISSIONS, AuditModule } from './modules/audit';
import {
  EmailWebhookModule,
  NOTIFICATIONS_PERMISSIONS,
  NotificationsModule,
} from './modules/notifications';
import { RbacModule } from './modules/rbac';

/**
 * Módulo raíz de la API interna. Cada módulo de dominio (P1+) vive en
 * `src/modules/<modulo>` y se importa aquí. No se expone directamente al
 * frontend: solo el Gateway la consume (ADR-002).
 */
@Module({})
export class ApiModule {
  /** Recibe la configuración ya validada por `loadConfig` en `main.ts`. */
  static forRoot(
    config: Pick<
      ApiConfig,
      | 'DATABASE_URL'
      | 'REDIS_URL'
      | 'API_READINESS_TIMEOUT_MS'
      | 'EMAIL_WEBHOOK_SECRET'
    >,
  ): DynamicModule {
    return {
      module: ApiModule,
      imports: [
        // /health y /ready (solo red interna), BE-01-015.
        HealthModule.forRoot({
          databaseUrl: config.DATABASE_URL,
          redisUrl: config.REDIS_URL,
          timeoutMs: config.API_READINESS_TIMEOUT_MS,
        }),
        // Catálogo de permisos, GET /api/v1/permissions (BE-05-002) y guard
        // global de permisos para todas las rutas (BE-05-003).
        RbacModule.forRoot({
          permissions: [NOTIFICATIONS_PERMISSIONS, AUDIT_PERMISSIONS],
        }),
        // Preferencias de notificación propias (BE-07-006) y registro de
        // mensajes (BE-07-004).
        NotificationsModule,
        // POST /webhooks/email-provider: avisos de entrega (BE-07-005).
        EmailWebhookModule.forRoot({ secret: config.EMAIL_WEBHOOK_SECRET }),
        // Búsqueda y exportación de la auditoría (BE-12-006).
        AuditModule,
      ],
    };
  }
}
