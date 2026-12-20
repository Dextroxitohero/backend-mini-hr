import { Controller, Get, Param } from '@nestjs/common';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ERROR_CATALOG,
  HttpErrorFilter,
  requestContextMiddleware,
} from '@app/common';
import type { OpenAPIObject, OperationObject } from '@nestjs/swagger';
import {
  API_V1_PREFIX,
  OPENAPI_JSON_PATH,
  OPENAPI_REFS,
  applyApiVersioning,
  buildOpenApiDocument,
  isOpenApiExposed,
  isUnversionedRoute,
  setupOpenApi,
} from './index';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
  verbose: () => undefined,
  fatal: () => undefined,
};

// Controllers de prueba: uno de negocio y los operativos sin versión.
@Controller('widgets')
class WidgetsController {
  @Get()
  list(): { items: unknown[] } {
    return { items: [] };
  }

  @Get(':id')
  get(@Param('id') id: string): { id: string } {
    return { id };
  }
}

@Controller('health')
class HealthController {
  @Get()
  health(): { status: string } {
    return { status: 'ok' };
  }
}

@Controller('ready')
class ReadyController {
  @Get()
  ready(): { status: string } {
    return { status: 'ready' };
  }
}

/** App en memoria con el mismo orden de capas que `main.ts`. */
async function createApp(nodeEnv: string): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [WidgetsController, HealthController, ReadyController],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.use(requestContextMiddleware(silentLogger));
  applyApiVersioning(app);
  setupOpenApi(app, nodeEnv);
  app.useGlobalFilters(new HttpErrorFilter(silentLogger));
  // Puerto efímero en loopback; sin dependencias externas.
  await app.listen(0, '127.0.0.1');
  return app;
}

async function get(
  app: INestApplication,
  path: string,
): Promise<{ status: number; body: unknown; requestId: string | null }> {
  const base = await app.getUrl();
  const res = await fetch(`${base.replace('[::1]', '127.0.0.1')}${path}`);
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as unknown) : undefined,
    requestId: res.headers.get('x-request-id'),
  };
}

describe('OpenAPI y versionado /api/v1 (BE-01-005)', () => {
  describe('documento generado', () => {
    let app: INestApplication;
    let document: OpenAPIObject;

    beforeAll(async () => {
      app = await createApp('development');
      document = buildOpenApiDocument(app);
    });

    afterAll(async () => {
      await app.close();
    });

    it('es OpenAPI 3.x con versión de contrato 1.x y servidor /api/v1', () => {
      expect(document.openapi).toMatch(/^3\./);
      expect(document.info.version).toMatch(/^1\.\d+\.\d+$/);
      expect(document.servers).toEqual([
        expect.objectContaining({ url: API_V1_PREFIX }),
      ]);
    });

    it('incluye ErrorEnvelope con los códigos base del catálogo como enum', () => {
      const schemas = document.components?.schemas ?? {};
      expect(schemas.ErrorEnvelope).toMatchObject({
        required: ['error'],
        properties: {
          error: {
            required: ['code', 'message', 'requestId'],
            properties: {
              code: { $ref: OPENAPI_REFS.errorCode },
              message: { type: 'string' },
              details: { type: 'array' },
              requestId: { type: 'string' },
            },
          },
        },
      });
      expect(schemas.ErrorCode).toMatchObject({
        type: 'string',
        enum: Object.keys(ERROR_CATALOG),
      });
    });

    it('declara X-Request-Id como parámetro y cabecera de respuesta reutilizables', () => {
      expect(document.components?.parameters?.XRequestId).toMatchObject({
        name: 'X-Request-Id',
        in: 'header',
        required: false,
      });
      expect(document.components?.headers?.XRequestId).toMatchObject({
        required: true,
      });
      expect(document.components?.responses?.Error).toMatchObject({
        headers: { 'X-Request-Id': { $ref: OPENAPI_REFS.requestIdHeader } },
        content: {
          'application/json': {
            schema: { $ref: OPENAPI_REFS.errorEnvelope },
          },
        },
      });
    });

    it('incluye la paginación por cursor como componentes', () => {
      const schemas = document.components?.schemas ?? {};
      expect(schemas.PageInfo).toMatchObject({
        required: ['limit', 'nextCursor', 'hasMore'],
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          nextCursor: { type: 'string', nullable: true },
          hasMore: { type: 'boolean' },
        },
      });
      expect(schemas.CursorPage).toMatchObject({
        required: ['items', 'page'],
        properties: { page: { $ref: OPENAPI_REFS.pageInfo } },
      });
      expect(document.components?.parameters?.PageLimit).toMatchObject({
        in: 'query',
        schema: { default: 20, minimum: 1, maximum: 100 },
      });
    });

    it('lista rutas de negocio sin prefijo (va en servers) y excluye health/ready', () => {
      expect(Object.keys(document.paths).sort()).toEqual([
        '/widgets',
        '/widgets/{id}',
      ]);
    });

    it('añade X-Request-Id y la respuesta de error por defecto a cada operación', () => {
      const operation = document.paths['/widgets']?.get as OperationObject;
      expect(operation.parameters).toContainEqual({
        $ref: OPENAPI_REFS.requestIdParameter,
      });
      expect(operation.responses.default).toEqual({
        $ref: OPENAPI_REFS.errorResponse,
      });
      expect(operation.responses['200']).toMatchObject({
        headers: { 'X-Request-Id': { $ref: OPENAPI_REFS.requestIdHeader } },
      });
    });

    it('no declara seguridad ni expone hosts, secretos o versiones de dependencias', () => {
      expect(document.components?.securitySchemes).toBeUndefined();
      expect(document.security).toBeUndefined();
      const json = JSON.stringify(document);
      expect(json).not.toMatch(/https?:\/\//);
      expect(json).not.toMatch(/localhost|127\.0\.0\.1|::1/);
      expect(json).not.toMatch(
        /password|redis|postgres|database_url|api_internal_url/i,
      );
      for (const pkg of ['@nestjs/core', '@nestjs/swagger', 'express']) {
        const { version } = jest.requireActual<{ version: string }>(
          `${pkg}/package.json`,
        );
        expect(json).not.toContain(version);
      }
    });
  });

  describe('publicación de /api/v1/openapi.json (D-API-3)', () => {
    it('se sirve fuera de producción como JSON con X-Request-Id', async () => {
      const app = await createApp('staging');
      try {
        const res = await get(app, OPENAPI_JSON_PATH);
        expect(res.status).toBe(200);
        expect(res.requestId).toBeTruthy();
        expect(res.body).toMatchObject({
          openapi: expect.stringMatching(/^3\./) as unknown,
          servers: [{ url: API_V1_PREFIX }],
        });
      } finally {
        await app.close();
      }
    });

    it('en producción la ruta no se monta y responde 404 con el envelope', async () => {
      const app = await createApp('production');
      try {
        const res = await get(app, OPENAPI_JSON_PATH);
        expect(res.status).toBe(404);
        expect(res.body).toEqual({
          error: {
            code: 'NOT_FOUND',
            message: ERROR_CATALOG.NOT_FOUND.message,
            requestId: res.requestId,
          },
        });
      } finally {
        await app.close();
      }
    });

    it('solo se expone en una lista cerrada de ambientes (fail-closed)', () => {
      expect(isOpenApiExposed('development')).toBe(true);
      expect(isOpenApiExposed('test')).toBe(true);
      expect(isOpenApiExposed('staging')).toBe(true);
      expect(isOpenApiExposed('production')).toBe(false);
      expect(isOpenApiExposed('prod')).toBe(false);
      expect(isOpenApiExposed('')).toBe(false);
    });
  });

  describe('prefijo /api/v1', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await createApp('production');
    });

    afterAll(async () => {
      await app.close();
    });

    it('aplica /api/v1 a las rutas de negocio', async () => {
      expect((await get(app, '/api/v1/widgets')).status).toBe(200);
      expect((await get(app, '/api/v1/widgets/abc')).body).toEqual({
        id: 'abc',
      });
    });

    it('una ruta de negocio sin versión responde 404 con envelope', async () => {
      const res = await get(app, '/widgets');
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
    });

    it('deja /health y /ready sin versión', async () => {
      expect(await get(app, '/health')).toMatchObject({
        status: 200,
        body: { status: 'ok' },
      });
      expect(await get(app, '/ready')).toMatchObject({
        status: 200,
        body: { status: 'ready' },
      });
      expect((await get(app, '/api/v1/health')).status).toBe(404);
      expect((await get(app, '/api/v1/ready')).status).toBe(404);
    });

    it('reconoce las rutas operativas con o sin barras', () => {
      expect(isUnversionedRoute('/health')).toBe(true);
      expect(isUnversionedRoute('ready/')).toBe(true);
      expect(isUnversionedRoute('/widgets')).toBe(false);
      expect(isUnversionedRoute('/healthz')).toBe(false);
    });
  });
});
