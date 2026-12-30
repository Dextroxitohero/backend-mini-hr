import { Controller, Get } from '@nestjs/common';
import type { LoggerService, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getRouteAccess } from '@app/authz';
import { ApiModule } from './api.module';
import { HealthController } from './health/health.controller';
import { configureHttpApp } from './http-app';
import { PermissionsController } from './modules/rbac';
import { OPENAPI_JSON_PATH } from './openapi';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

/** Rutas montadas en el adaptador HTTP, fuera de los guards de Nest. */
const ROUTES_OUTSIDE_NEST = [`GET ${OPENAPI_JSON_PATH}`];

const compile = (controllers: Type[] = []) =>
  // Valores sintéticos: compilar no abre conexiones (las sondas conectan
  // solo cuando se llama a GET /ready).
  Test.createTestingModule({
    imports: [
      ApiModule.forRoot({
        DATABASE_URL: 'postgresql://u:solo-prueba-unitaria@127.0.0.1:1/db',
        REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:1/0',
        API_READINESS_TIMEOUT_MS: 100,
      }),
    ],
    controllers,
  }).compile();

interface Layer {
  readonly handle: object & { readonly stack?: Layer[] };
  readonly route?: {
    readonly path: string;
    readonly methods: Record<string, boolean>;
    readonly stack: Layer[];
  };
}

type Route = readonly [route: string, access: string | undefined];

/**
 * Todas las rutas del router de Express con el acceso que declaran. Nest copia
 * los metadatos de cada método al handler que registra.
 */
function routesOf(layers: Layer[]): Route[] {
  return layers.flatMap(({ handle, route }): Route[] => {
    if (!route) return handle.stack ? routesOf(handle.stack) : [];
    const access = getRouteAccess(route.stack[0].handle)?.kind;
    return Object.keys(route.methods).map((method) => [
      `${method.toUpperCase()} ${route.path}`,
      access,
    ]);
  });
}

async function registeredRoutes(controllers: Type[] = []) {
  const app = (
    await compile(controllers)
  ).createNestApplication<NestExpressApplication>({ logger: false });
  try {
    configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
    await app.init();
    const { router } = app.getHttpAdapter().getInstance() as unknown as {
      router: { stack: Layer[] };
    };
    return routesOf(router.stack);
  } finally {
    await app.close();
  }
}

const undeclared = (routes: Route[]) =>
  routes
    .filter(
      ([route, access]) => !access && !ROUTES_OUTSIDE_NEST.includes(route),
    )
    .map(([route]) => route);

describe('ApiModule', () => {
  it('compila el módulo raíz con health/ready y rbac, y cierra limpio', async () => {
    const moduleRef = await compile();

    expect(moduleRef.get(ApiModule)).toBeInstanceOf(ApiModule);
    expect(moduleRef.get(HealthController)).toBeInstanceOf(HealthController);
    expect(moduleRef.get(PermissionsController)).toBeInstanceOf(
      PermissionsController,
    );
    await moduleRef.close();
  });

  describe('acceso declarado por ruta (BE-05-003)', () => {
    it('todas las rutas llevan @RequirePermissions o @Public', async () => {
      const routes = await registeredRoutes();
      expect(undeclared(routes)).toEqual([]);
      expect(routes).toContainEqual(['GET /api/v1/permissions', 'permissions']);
      // Una excepción que ya no exista debe salir de la lista.
      expect(routes.map(([route]) => route)).toEqual(
        expect.arrayContaining(ROUTES_OUTSIDE_NEST),
      );
    });

    it('solo /health y /ready son públicas', async () => {
      const routes = await registeredRoutes();
      expect(
        routes.filter(([, access]) => access === 'public').map(([r]) => r),
      ).toEqual(['GET /health', 'GET /ready']);
    });

    it('detecta una ruta nueva sin decorador, y el guard la deniega', async () => {
      @Controller('forgotten')
      class ForgottenController {
        @Get()
        list() {
          return { items: [] };
        }
      }
      expect(undeclared(await registeredRoutes([ForgottenController]))).toEqual(
        ['GET /api/v1/forgotten'],
      );

      const app = (
        await compile([ForgottenController])
      ).createNestApplication<NestExpressApplication>({ logger: false });
      try {
        configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
        await app.listen(0, '127.0.0.1');
        const res = await fetch(`${await app.getUrl()}/api/v1/forgotten`);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
          error: { code: 'FORBIDDEN' },
        });
      } finally {
        await app.close();
      }
    });
  });
});
