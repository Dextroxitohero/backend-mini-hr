import { Module } from '@nestjs/common';
import { AuditRepository, AuditSink, LogAuditSink } from '@app/audit';
import { AuditEventsController } from './audit-events.controller';
import { ExportAuditEventsUseCase } from './export-audit-events.use-case';
import { GetAuditEventUseCase } from './get-audit-event.use-case';
import { SearchAuditEventsUseCase } from './search-audit-events.use-case';
import { UnavailableAuditRepository } from './unavailable-audit.repository';

/**
 * 12-audit en la API: búsqueda y exportación de eventos (BE-12-006). Exige
 * `AUDIT_PERMISSIONS` en el catálogo.
 */
@Module({
  controllers: [AuditEventsController],
  providers: [
    SearchAuditEventsUseCase,
    GetAuditEventUseCase,
    ExportAuditEventsUseCase,
    // Sin persistencia hasta ADR-009: 503 al leer y solo log al escribir.
    { provide: AuditRepository, useClass: UnavailableAuditRepository },
    { provide: AuditSink, useClass: LogAuditSink },
  ],
})
export class AuditModule {}
