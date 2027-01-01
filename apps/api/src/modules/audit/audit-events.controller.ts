import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  StreamableFile,
  applyDecorators,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger';
import {
  AUDIT_ACTIONS,
  AUDIT_OUTCOMES,
  AUDIT_RESOURCE_TYPES,
} from '@app/audit';
import { CurrentAuthorization, RequirePermissions } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { formatInstant } from '@app/common';
import { toAuditCsv } from './audit-csv';
import { AuditEventIdPipe } from './audit-event-id.pipe';
import {
  AUDIT_FILTERS,
  AUDIT_SORTS,
  DEFAULT_AUDIT_SORT,
  DEFAULT_PAGE_LIMIT,
  DEFAULT_RANGE_DAYS,
  MAX_PAGE_LIMIT,
  MAX_RANGE_DAYS,
  parseExportAudit,
  parseSearchAudit,
} from './audit-input';
import type { AuditFilter } from './audit-input';
import {
  AUDIT_EVENT_SCHEMA,
  AUDIT_PAGE_SCHEMA,
  toAuditEventResponse,
  toAuditPageResponse,
} from './audit-response';
import type { AuditEventResponse, AuditPageResponse } from './audit-response';
import { EXPORT_AUDIT, READ_AUDIT } from './audit.permissions';
import { ExportAuditEventsUseCase } from './export-audit-events.use-case';
import { GetAuditEventUseCase } from './get-audit-event.use-case';
import { SearchAuditEventsUseCase } from './search-audit-events.use-case';

const ID_SCHEMA = { type: 'string', minLength: 1, maxLength: 128 } as const;
const INSTANT_SCHEMA = { type: 'string', format: 'date-time' } as const;
const FILTER_SCHEMAS: Record<AuditFilter, SchemaObject> = {
  actorId: ID_SCHEMA,
  resourceType: { type: 'string', enum: [...AUDIT_RESOURCE_TYPES] },
  resourceId: { ...ID_SCHEMA, maxLength: 257 },
  action: { type: 'string', enum: [...AUDIT_ACTIONS] },
  outcome: { type: 'string', enum: [...AUDIT_OUTCOMES] },
  requestId: ID_SCHEMA,
  from: {
    ...INSTANT_SCHEMA,
    description: `Incluido; por defecto, ${DEFAULT_RANGE_DAYS} días antes de \`to\`. El rango no pasa de ${MAX_RANGE_DAYS} días.`,
  },
  to: { ...INSTANT_SCHEMA, description: 'Excluido; por defecto, ahora.' },
};

const ApiAuditFilters = () =>
  applyDecorators(
    ...AUDIT_FILTERS.map((name) =>
      ApiQuery({ name, required: false, schema: FILTER_SCHEMAS[name] }),
    ),
    ApiQuery({
      name: 'sort',
      required: false,
      schema: {
        type: 'string',
        enum: [...AUDIT_SORTS],
        default: DEFAULT_AUDIT_SORT,
      },
    }),
  );

/** Eventos de auditoría del ámbito activo (contracts/API.md §13.2). */
@Controller('audit-events')
export class AuditEventsController {
  constructor(
    private readonly searchEvents: SearchAuditEventsUseCase,
    private readonly getEvent: GetAuditEventUseCase,
    private readonly exportEvents: ExportAuditEventsUseCase,
  ) {}

  @Get()
  @RequirePermissions(READ_AUDIT)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Eventos de auditoría del ámbito activo',
    description:
      'Requiere `audit:read` (tenant) o `platform-audit:read` (plataforma, solo operaciones de plataforma).',
  })
  @ApiAuditFilters()
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_PAGE_LIMIT,
      default: DEFAULT_PAGE_LIMIT,
    },
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description:
      '`page.nextCursor` de la página anterior, con el mismo `sort` y los mismos filtros.',
    schema: { type: 'string' },
  })
  @ApiOkResponse({
    description: 'Página de eventos.',
    schema: AUDIT_PAGE_SCHEMA,
  })
  async list(
    @CurrentAuthorization() context: AuthorizationContext,
    @Query() query: Record<string, unknown>,
  ): Promise<AuditPageResponse> {
    const input = parseSearchAudit(query);
    const page = await this.searchEvents.execute(context, input);
    return toAuditPageResponse(page, input.limit);
  }

  /** Antes que `:eventId`: si no, `export` sería un id. */
  @Get('export')
  @RequirePermissions(EXPORT_AUDIT)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Exporta los eventos a CSV',
    description:
      'Requiere `audit:export` (tenant) o `platform-audit:export` (plataforma). Queda auditada. `422 AUDIT_EXPORT_TOO_LARGE` con más de 10 000 eventos.',
  })
  @ApiAuditFilters()
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'CSV en UTF-8 con BOM, como archivo adjunto.',
    schema: { type: 'string' },
  })
  async export(
    @CurrentAuthorization() context: AuthorizationContext,
    @Query() query: Record<string, unknown>,
  ): Promise<StreamableFile> {
    const now = new Date();
    const events = await this.exportEvents.execute(
      context,
      parseExportAudit(query, now),
    );
    const date = formatInstant(now).slice(0, 10);
    // Con `@Header`, un error saldría también como un CSV adjunto.
    return new StreamableFile(Buffer.from(toAuditCsv(events)), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="audit-events-${date}.csv"`,
    });
  }

  @Get(':eventId')
  @RequirePermissions(READ_AUDIT)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Un evento de auditoría',
    description:
      'Requiere `audit:read` (tenant) o `platform-audit:read` (plataforma). `404` fuera del ámbito.',
  })
  @ApiOkResponse({ description: 'El evento.', schema: AUDIT_EVENT_SCHEMA })
  async get(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('eventId', AuditEventIdPipe) eventId: string,
  ): Promise<AuditEventResponse> {
    return toAuditEventResponse(await this.getEvent.execute(context, eventId));
  }
}
