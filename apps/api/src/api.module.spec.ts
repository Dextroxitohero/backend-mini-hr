import { Controller, Get, Post } from '@nestjs/common';
import type { LoggerService, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { NODE_ENVS } from '@app/config';
import type { NodeEnv } from '@app/config';
import { ApiModule } from './api.module';
import { HealthController } from './health/health.controller';
import { configureHttpApp } from './http-app';
import {
  PermissionsController,
  RoleAssignmentsController,
  RolesController,
} from './modules/rbac';
import { OPENAPI_JSON_PATH } from './openapi';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

/**
 * Rutas montadas en el adaptador HTTP, fuera de los guards de Nest. En
 * producción no hay ninguna (D-API-3).
 */
const routesOutsideNest = (nodeEnv: NodeEnv): string[] =>
  nodeEnv === 'production' ? [] : [`GET ${OPENAPI_JSON_PATH}`];

/** Módulos que se vuelven a cargar en cada entorno; ver `inspectApp`. */
interface LoadedModules {
  readonly testing: typeof import('@nestjs/testing');
  readonly express: typeof import('express');
  readonly authz: typeof import('@app/authz');
  readonly common: typeof import('@app/common');
  readonly api: typeof import('./api.module');
  readonly httpApp: typeof import('./http-app');
}

const loadModules = (): LoadedModules => ({
  testing: jest.requireActual('@nestjs/testing'),
  express: jest.requireActual('express'),
  authz: jest.requireActual('@app/authz'),
  common: jest.requireActual('@app/common'),
  api: jest.requireActual('./api.module'),
  httpApp: jest.requireActual('./http-app'),
});

type Handler = (...args: never[]) => unknown;

/**
 * Capas sin ruta (`app.use`) que admite la API, en su orden. Se ejecutan fuera
 * de los guards, así que la lista es cerrada: una capa nueva se añade aquí con su
 * motivo, y solo si no sirve ningún endpoint. El versionado no monta ninguna.
 *
 * Las capas anónimas se reconocen por su código fuente. Los parsers también, y
 * completo: Nest no monta el suyo si ya hay una capa con ese nombre.
 */
const LAYERS_WITHOUT_ROUTE: readonly (readonly [
  name: string,
  matches: (handle: Handler, modules: LoadedModules) => boolean,
])[] = [
  // Adaptador de Nest: `setOnRequestHook` y `setOnResponseHook`; solo llama a next().
  ['hooks de Nest', (handle) => String(handle).includes('onResponseHook')],
  // X-Request-Id y contexto de los logs.
  [
    'requestContext',
    (handle, { common }) =>
      String(handle) === String(common.requestContextMiddleware(silentLogger)),
  ],
  // Quita las cabeceras condicionales: sin 304 (contracts/API.md §5.1).
  [
    'ignoreCacheConditionals',
    (handle, { common }) => handle === common.ignoreCacheConditionals,
  ],
  // Bytes del webhook de correo, para comprobar su firma; solo rellena
  // `req.body`, y solo en su ruta (BE-07-005).
  [
    'rawParser',
    (handle, { express }) => String(handle) === String(express.raw()),
  ],
  // Parsers de cuerpo que Nest monta por defecto; solo rellenan `req.body`.
  [
    'jsonParser',
    (handle, { express }) => String(handle) === String(express.json()),
  ],
  [
    'urlencodedParser',
    (handle, { express }) => String(handle) === String(express.urlencoded()),
  ],
  // Final de Nest: 404 de lo que no casa con ninguna ruta, y filtro de errores.
  ['404 de Nest', (handle) => isNestCallback(handle, 3)],
  ['errores de Nest', (handle) => isNestCallback(handle, 4)],
];

const isNestCallback = (handle: Handler, args: number) =>
  handle.length === args && String(handle).includes('await targetCallback(');

const compile = (
  controllers: Type[] = [],
  { testing, api }: Pick<LoadedModules, 'testing' | 'api'> = {
    testing: { Test } as LoadedModules['testing'],
    api: { ApiModule },
  },
) =>
  // Valores sintéticos: compilar no abre conexiones (las sondas conectan
  // solo cuando se llama a GET /ready).
  testing.Test.createTestingModule({
    imports: [
      api.ApiModule.forRoot({
        DATABASE_URL: 'postgresql://u:solo-prueba-unitaria@127.0.0.1:1/db',
        REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:1/0',
        API_READINESS_TIMEOUT_MS: 100,
      }),
    ],
    controllers,
  }).compile();

interface Layer {
  readonly handle: Handler & { readonly stack?: Layer[] };
  /** Ruta de montaje; `slash` es `true` si la capa ve todas las peticiones. */
  readonly rawPath: unknown;
  readonly slash: boolean;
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
function routesOf(layers: Layer[], modules: LoadedModules): Route[] {
  return layers.flatMap(({ handle, route }): Route[] => {
    if (!route) return handle.stack ? routesOf(handle.stack, modules) : [];
    const access = modules.authz.getRouteAccess(route.stack[0].handle)?.kind;
    return Object.keys(route.methods).map((method) => [
      `${method.toUpperCase()} ${route.path}`,
      access,
    ]);
  });
}

/** Nombre en la lista cerrada de cada capa sin ruta, o cómo está montada. */
const layersWithoutRoute = (
  layers: Layer[],
  modules: LoadedModules,
): string[] =>
  layers
    .filter(({ route }) => !route)
    .map(({ handle, rawPath, slash }) => {
      const known = LAYERS_WITHOUT_ROUTE.find(([, matches]) =>
        matches(handle, modules),
      );
      return slash && known
        ? known[0]
        : `desconocida: ${handle.name || 'anónima'} en ${String(rawPath)}`;
    });

interface AppOptions {
  readonly nodeEnv?: NodeEnv;
  /** Controllers temporales; los decoradores de `@app/authz`, de `modules`. */
  readonly controllers?: Type[] | ((modules: LoadedModules) => Type[]);
  /** Capas temporales, montadas después de `configureHttpApp`. */
  readonly mount?: (
    app: NestExpressApplication,
    modules: LoadedModules,
  ) => void;
}

interface AppInspection {
  readonly routes: Route[];
  /** Capas sin ruta, por su nombre en la lista cerrada. */
  readonly layers: string[];
}

/**
 * Rutas y capas de la API en un entorno. Vuelve a cargar todos los módulos con
 * ese `NODE_ENV` en el proceso: así también cuentan las capas que dependen de una
 * constante de módulo o de un decorador que lo lea al importar (L-3).
 */
async function inspectApp({
  nodeEnv = 'test',
  controllers,
  mount,
}: AppOptions = {}): Promise<AppInspection> {
  const env = jest.replaceProperty(process, 'env', {
    ...process.env,
    NODE_ENV: nodeEnv,
  });
  let inspection: AppInspection | undefined;
  try {
    await jest.isolateModulesAsync(async () => {
      const modules = loadModules();
      const app = (
        await compile(
          typeof controllers === 'function'
            ? controllers(modules)
            : controllers,
          modules,
        )
      ).createNestApplication<NestExpressApplication>({ logger: false });
      try {
        modules.httpApp.configureHttpApp(
          app,
          { NODE_ENV: nodeEnv },
          silentLogger,
        );
        mount?.(app, modules);
        await app.init();
        const { router } = app.getHttpAdapter().getInstance() as unknown as {
          router: { stack: Layer[] };
        };
        inspection = {
          routes: routesOf(router.stack, modules),
          layers: layersWithoutRoute(router.stack, modules),
        };
      } finally {
        await app.close();
      }
    });
  } finally {
    env.restore();
  }
  if (!inspection) throw new Error('No se pudo inspeccionar la API');
  return inspection;
}

const undeclared = (routes: Route[]) => routesWith(routes, undefined);
const routesWith = (routes: Route[], kind: string | undefined) =>
  routes.filter(([, access]) => access === kind).map(([route]) => route);

/** Recargar Nest entero tarda más que el límite de Jest en una máquina cargada. */
const RELOAD_TIMEOUT_MS = 60_000;

describe('ApiModule', () => {
  it('compila el módulo raíz con health/ready y rbac, y cierra limpio', async () => {
    const moduleRef = await compile();

    expect(moduleRef.get(ApiModule)).toBeInstanceOf(ApiModule);
    expect(moduleRef.get(HealthController)).toBeInstanceOf(HealthController);
    expect(moduleRef.get(PermissionsController)).toBeInstanceOf(
      PermissionsController,
    );
    expect(moduleRef.get(RolesController)).toBeInstanceOf(RolesController);
    expect(moduleRef.get(RoleAssignmentsController)).toBeInstanceOf(
      RoleAssignmentsController,
    );
    await moduleRef.close();
  });

  describe('acceso declarado por ruta (BE-05-003)', () => {
    const KNOWN_LAYERS = LAYERS_WITHOUT_ROUTE.map(([name]) => name);

    describe.each(NODE_ENVS)('con NODE_ENV=%s', (nodeEnv) => {
      let routes: Route[];
      let layers: string[];

      beforeAll(async () => {
        ({ routes, layers } = await inspectApp({ nodeEnv }));
      }, RELOAD_TIMEOUT_MS);

      it('todas las rutas declaran su acceso', () => {
        // Igualdad exacta: una excepción que ya no exista debe salir de la lista.
        expect(undeclared(routes)).toEqual(routesOutsideNest(nodeEnv));
        expect(routesWith(routes, 'permissions')).toEqual([
          'GET /api/v1/permissions',
          'GET /api/v1/roles',
          'GET /api/v1/roles/:roleId',
          'POST /api/v1/roles',
          'PATCH /api/v1/roles/:roleId',
          'PUT /api/v1/roles/:roleId/permissions',
          'DELETE /api/v1/roles/:roleId',
          'GET /api/v1/role-assignments',
          'POST /api/v1/role-assignments',
          'DELETE /api/v1/role-assignments/:membershipId/:roleId',
          'GET /api/v1/notifications/messages',
          'GET /api/v1/notifications/messages/:messageId',
          'POST /api/v1/notifications/messages/:messageId/retry',
          'GET /api/v1/audit-events',
          'GET /api/v1/audit-events/export',
          'GET /api/v1/audit-events/:eventId',
        ]);
      });

      it('solo son públicas las rutas operativas y el webhook firmado', () => {
        expect(routesWith(routes, 'public')).toEqual([
          'GET /health',
          'GET /ready',
          'POST /webhooks/email-provider',
        ]);
      });

      it('solo lo propio de quien llama se conforma con la sesión', () => {
        expect(routesWith(routes, 'session')).toEqual([
          'GET /api/v1/permissions/effective',
          'GET /api/v1/notification-preferences',
          'PUT /api/v1/notification-preferences',
        ]);
      });

      it('las capas sin ruta son las de la lista cerrada', () => {
        expect(layers).toEqual(KNOWN_LAYERS);
      });
    });

    const respond = (_req: unknown, res: { end: () => void }) => res.end();
    it.each<[string, NonNullable<AppOptions['mount']>, string]>([
      [
        'un endpoint',
        (app) => app.use('/api/v1/x', respond),
        'desconocida: respond en /api/v1/x',
      ],
      [
        'una capa en la raíz',
        (app) => app.use(respond),
        'desconocida: respond en /',
      ],
      [
        'una capa conocida en otra ruta',
        (app, { common }) =>
          app.use('/api/v1/x', common.ignoreCacheConditionals),
        'desconocida: ignoreCacheConditionals en /api/v1/x',
      ],
      [
        'un endpoint con el nombre de un parser',
        (app) =>
          app.use(function jsonParser(_req: unknown, res: { end: () => void }) {
            res.end();
          }),
        'desconocida: jsonParser en /',
      ],
      [
        'un parser suplantado que contiene parte del código del original',
        (app) =>
          app.use(function jsonParser(
            _req: unknown,
            res: { end: (body: string) => void },
          ) {
            res.end('read(req, res, next, parse, debug, readOptions)');
          }),
        'desconocida: jsonParser en /',
      ],
      [
        'una capa conocida repetida',
        (app, { common }) => app.use(common.ignoreCacheConditionals),
        'ignoreCacheConditionals',
      ],
    ])(
      'detecta con app.use %s',
      async (_label, mount, expected) => {
        const { layers } = await inspectApp({ mount });
        expect(layers).not.toEqual(KNOWN_LAYERS);
        // Justo detrás de las capas de `configureHttpApp`.
        expect(layers[KNOWN_LAYERS.indexOf('jsonParser')]).toBe(expected);
      },
      RELOAD_TIMEOUT_MS,
    );

    it(
      'detecta otra ruta /webhooks/*, pública o sin declarar',
      async () => {
        const routesWithWebhook = async (isPublic: boolean) => {
          const { routes } = await inspectApp({
            controllers: ({ authz }) => {
              @Controller('webhooks/otro')
              class OtherWebhookController {
                @Post()
                @(isPublic ? authz.Public() : () => undefined)
                receive() {
                  return {};
                }
              }
              return [OtherWebhookController];
            },
          });
          return routes;
        };
        const route = 'POST /api/v1/webhooks/otro';
        // La lista exacta de rutas públicas de arriba fallaría con esta.
        expect(routesWith(await routesWithWebhook(true), 'public')).toContain(
          route,
        );
        expect(undeclared(await routesWithWebhook(false))).toContain(route);
      },
      RELOAD_TIMEOUT_MS,
    );

    it(
      'detecta una ruta nueva sin decorador, y el guard la deniega',
      async () => {
        @Controller('forgotten')
        class ForgottenController {
          @Get()
          list() {
            return { items: [] };
          }
        }
        const { routes } = await inspectApp({
          controllers: [ForgottenController],
        });
        expect(undeclared(routes)).toEqual([
          ...routesOutsideNest('test'),
          'GET /api/v1/forgotten',
        ]);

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
      },
      RELOAD_TIMEOUT_MS,
    );
  });
});
