import { Controller, Get } from '@nestjs/common';
import type { LoggerService, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getRouteAccess } from '@app/authz';
import { ignoreCacheConditionals, requestContextMiddleware } from '@app/common';
import { NODE_ENVS } from '@app/config';
import type { NodeEnv } from '@app/config';
import express from 'express';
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

/**
 * Rutas montadas en el adaptador HTTP, fuera de los guards de Nest. En
 * producción no hay ninguna (D-API-3).
 */
const routesOutsideNest = (nodeEnv: NodeEnv): string[] =>
  nodeEnv === 'production' ? [] : [`GET ${OPENAPI_JSON_PATH}`];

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
  matches: (handle: Handler) => boolean,
])[] = [
  // Adaptador de Nest: `setOnRequestHook` y `setOnResponseHook`; solo llama a next().
  ['hooks de Nest', (handle) => String(handle).includes('onResponseHook')],
  // X-Request-Id y contexto de los logs.
  [
    'requestContext',
    (handle) =>
      String(handle) === String(requestContextMiddleware(silentLogger)),
  ],
  // Quita las cabeceras condicionales: sin 304 (contracts/API.md §5.1).
  ['ignoreCacheConditionals', (handle) => handle === ignoreCacheConditionals],
  // Parsers de cuerpo que Nest monta por defecto; solo rellenan `req.body`.
  ['jsonParser', (handle) => String(handle) === String(express.json())],
  [
    'urlencodedParser',
    (handle) => String(handle) === String(express.urlencoded()),
  ],
  // Final de Nest: 404 de lo que no casa con ninguna ruta, y filtro de errores.
  ['404 de Nest', (handle) => isNestCallback(handle, 3)],
  ['errores de Nest', (handle) => isNestCallback(handle, 4)],
];

const isNestCallback = (handle: Handler, args: number) =>
  handle.length === args && String(handle).includes('await targetCallback(');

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

/** Nombre en la lista cerrada de cada capa sin ruta, o cómo está montada. */
const layersWithoutRoute = (layers: Layer[]): string[] =>
  layers
    .filter(({ route }) => !route)
    .map(({ handle, rawPath, slash }) => {
      const known = LAYERS_WITHOUT_ROUTE.find(([, matches]) => matches(handle));
      return slash && known
        ? known[0]
        : `desconocida: ${handle.name || 'anónima'} en ${String(rawPath)}`;
    });

interface AppOptions {
  readonly controllers?: Type[];
  readonly nodeEnv?: NodeEnv;
  /** Capas temporales, montadas después de `configureHttpApp`. */
  readonly mount?: (app: NestExpressApplication) => void;
}

async function registeredLayers({
  controllers,
  nodeEnv = 'test',
  mount,
}: AppOptions = {}): Promise<Layer[]> {
  // También en el entorno del proceso, por si algún módulo lo lee de ahí.
  const env = jest.replaceProperty(process, 'env', {
    ...process.env,
    NODE_ENV: nodeEnv,
  });
  let app: NestExpressApplication | undefined;
  try {
    app = (
      await compile(controllers)
    ).createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app, { NODE_ENV: nodeEnv }, silentLogger);
    mount?.(app);
    await app.init();
    const { router } = app.getHttpAdapter().getInstance() as unknown as {
      router: { stack: Layer[] };
    };
    return [...router.stack];
  } finally {
    await app?.close();
    env.restore();
  }
}

const registeredRoutes = async (options?: AppOptions) =>
  routesOf(await registeredLayers(options));

const undeclared = (routes: Route[]) =>
  routes.filter(([, access]) => !access).map(([route]) => route);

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
    const KNOWN_LAYERS = LAYERS_WITHOUT_ROUTE.map(([name]) => name);

    describe.each(NODE_ENVS)('con NODE_ENV=%s', (nodeEnv) => {
      it('todas las rutas llevan @RequirePermissions o @Public', async () => {
        const routes = await registeredRoutes({ nodeEnv });
        // Igualdad exacta: una excepción que ya no exista debe salir de la lista.
        expect(undeclared(routes)).toEqual(routesOutsideNest(nodeEnv));
        expect(routes).toContainEqual([
          'GET /api/v1/permissions',
          'permissions',
        ]);
      });

      it('solo /health y /ready son públicas', async () => {
        const routes = await registeredRoutes({ nodeEnv });
        expect(
          routes.filter(([, access]) => access === 'public').map(([r]) => r),
        ).toEqual(['GET /health', 'GET /ready']);
      });

      it('las capas sin ruta son las de la lista cerrada', async () => {
        expect(layersWithoutRoute(await registeredLayers({ nodeEnv }))).toEqual(
          KNOWN_LAYERS,
        );
      });
    });

    const respond = (_req: unknown, res: { end: () => void }) => res.end();
    it.each<[string, (app: NestExpressApplication) => void, string]>([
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
        (app) => app.use('/api/v1/x', ignoreCacheConditionals),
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
        (app) => app.use(ignoreCacheConditionals),
        'ignoreCacheConditionals',
      ],
    ])('detecta con app.use %s', async (_label, mount, expected) => {
      const layers = layersWithoutRoute(await registeredLayers({ mount }));
      expect(layers).not.toEqual(KNOWN_LAYERS);
      // Justo detrás de las capas de `configureHttpApp`.
      expect(layers[KNOWN_LAYERS.indexOf('jsonParser')]).toBe(expected);
    });

    it('detecta una ruta nueva sin decorador, y el guard la deniega', async () => {
      @Controller('forgotten')
      class ForgottenController {
        @Get()
        list() {
          return { items: [] };
        }
      }
      expect(
        undeclared(
          await registeredRoutes({ controllers: [ForgottenController] }),
        ),
      ).toEqual([...routesOutsideNest('test'), 'GET /api/v1/forgotten']);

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
