import { Controller, Get, Header, Param } from '@nestjs/common';
import type { INestApplication, LoggerService, Type } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ERROR_CATALOG, HttpErrorFilter } from '@app/common';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  AuthzModule,
  CurrentAuthorization,
  PermissionEvaluator,
  PermissionsGuard,
  Public,
  RequirePermissions,
  RequireSession,
  assertSameTenant,
  getRouteAccess,
} from './index';
import type {
  AuthorizationContext,
  AuthorizationContextProvider,
  PermissionsByScope,
} from './index';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const WIDGETS = new Map([
  ['w-a', { id: 'w-a', tenantId: 'tenant-a' }],
  ['w-b', { id: 'w-b', tenantId: 'tenant-b' }],
]);

@Controller('widgets')
class WidgetsController {
  @Get('public')
  @Public()
  open() {
    return { ok: true };
  }

  @Get('undeclared')
  undeclared() {
    return { ok: true };
  }

  @Get('session')
  @RequireSession()
  session() {
    return { ok: true };
  }

  @Get('all')
  @RequirePermissions('widgets:read', 'widgets:audit')
  all() {
    return { ok: true };
  }

  @Get('by-scope')
  @RequirePermissions({
    tenant: ['widgets:read', 'widgets:audit'],
    platform: 'platform-roles:read',
  })
  byScope() {
    return { ok: true };
  }

  @Get('own')
  @RequirePermissions('own-widgets:read')
  own() {
    return { ok: true };
  }

  @Get('context')
  @Header('Cache-Control', 'private')
  @RequirePermissions('widgets:read')
  context(@CurrentAuthorization() context: AuthorizationContext) {
    return context;
  }

  @Get('public-context')
  @Public()
  publicContext(@CurrentAuthorization() context: AuthorizationContext) {
    return context;
  }

  @Get('items/:id')
  @RequirePermissions('widgets:read')
  item(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('id') id: string,
  ) {
    const widget = WIDGETS.get(id);
    assertSameTenant(context, widget);
    return widget;
  }
}

/** Sobrescribe un método protegido sin volver a declarar su acceso. */
@Controller('inherited')
class InheritedController extends WidgetsController {
  override open() {
    return { ok: true };
  }
}
Get('public')(
  InheritedController.prototype,
  'open',
  Object.getOwnPropertyDescriptor(InheritedController.prototype, 'open')!,
);

const tenant = (...permissions: string[]): AuthorizationContext => ({
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions,
});
const self = (...permissions: string[]): AuthorizationContext => ({
  ...tenant(...permissions),
  scope: 'self',
  tenantId: 'tenant-a',
});
const platform = (...permissions: string[]): AuthorizationContext => ({
  userId: 'usuario-p',
  scope: 'platform',
  tenantId: null,
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions,
});

const authzModule = () =>
  AuthzModule.forRoot({
    permissions: [
      [
        { key: 'widgets:read', scope: 'company', description: 'Sintético' },
        { key: 'widgets:audit', scope: 'tenant', description: 'Sintético' },
        { key: 'own-widgets:read', scope: 'self', description: 'Sintético' },
      ],
    ],
  });

async function createApp(
  controllers: Type[],
  evaluator?: PermissionEvaluator,
): Promise<INestApplication> {
  const builder = Test.createTestingModule({
    imports: [authzModule()],
    controllers,
    providers: [{ provide: APP_GUARD, useClass: PermissionsGuard }],
  });
  if (evaluator) {
    builder.overrideProvider(PermissionEvaluator).useValue(evaluator);
  }
  const app = (await builder.compile()).createNestApplication({
    logger: false,
  });
  app.useGlobalFilters(new HttpErrorFilter(silentLogger));
  return app;
}

describe('PermissionsGuard (BE-05-003)', () => {
  let app: INestApplication;
  let base: string;
  let getContext: jest.SpyInstance;

  async function start(evaluator?: PermissionEvaluator) {
    app = await createApp([WidgetsController, InheritedController], evaluator);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    getContext = jest.spyOn(
      app.get<AuthorizationContextProvider>(AUTHORIZATION_CONTEXT_PROVIDER),
      'getContext',
    );
  }

  async function get(
    path: string,
    context?: AuthorizationContext,
    headers: Record<string, string> = {},
  ) {
    // Sin contexto se usa el adaptador real de runtime, sin sesión.
    if (context) getContext.mockResolvedValue(context);
    else getContext.mockRestore();
    const res = await fetch(`${base}/${path}`, { headers });
    const body = (await res.json()) as { error?: { code: string } };
    return {
      status: res.status,
      code: body.error?.code,
      cacheControl: res.headers.get('cache-control'),
      body,
    };
  }

  afterEach(() => app.close());

  describe('matriz de acceso', () => {
    const W = 'widgets';
    const R = 'widgets:read';
    const A = 'widgets:audit';
    const P = 'platform-roles:read';
    const O = 'own-widgets:read';

    it.each<[string, string, AuthorizationContext | undefined, number]>([
      ['@Public sin sesión', `${W}/public`, undefined, 200],
      ['@RequireSession sin sesión', `${W}/session`, undefined, 401],
      ['@RequireSession en tenant', `${W}/session`, tenant(), 200],
      ['@RequireSession en self', `${W}/session`, self(), 200],
      ['@RequireSession en plataforma', `${W}/session`, platform(), 200],
      ['sin decorador, sin sesión', `${W}/undeclared`, undefined, 403],
      ['sin decorador, con permisos', `${W}/undeclared`, tenant(R, A), 403],
      ['método heredado sin decorador', 'inherited/public', tenant(R), 403],
      ['sin sesión', `${W}/all`, undefined, 401],
      ['todos los permisos', `${W}/all`, tenant(R, A), 200],
      ['falta uno', `${W}/all`, tenant(R), 403],
      ['sin permisos', `${W}/all`, tenant(), 403],
      ['permiso de tenant en plataforma', `${W}/all`, platform(R, A), 403],
      ['permiso de tenant en self', `${W}/all`, self(R, A), 403],
      ['por ámbito, sin sesión', `${W}/by-scope`, undefined, 401],
      ['por ámbito, tenant', `${W}/by-scope`, tenant(R, A), 200],
      ['por ámbito, tenant incompleto', `${W}/by-scope`, tenant(R), 403],
      ['por ámbito, plataforma', `${W}/by-scope`, platform(P), 200],
      ['clave de plataforma en tenant', `${W}/by-scope`, tenant(P), 403],
      ['clave de tenant en plataforma', `${W}/by-scope`, platform(R, A), 403],
      ['por ámbito, self no listado', `${W}/by-scope`, self(R, A, P, O), 403],
      ['permiso self en self', `${W}/own`, self(O), 200],
      ['permiso self en tenant', `${W}/own`, tenant(O), 200],
      ['permiso self en plataforma', `${W}/own`, platform(O), 403],
    ])('%s: %s', async (_label, path, context, status) => {
      await start();
      const res = await get(path, context);
      const denied = { 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN' }[status];
      expect([res.status, res.code]).toEqual([status, denied]);
      if (denied) expect(res.cacheControl).toBe('no-store');
    });
  });

  it('otro tenant responde el mismo 404 que un recurso inexistente', async () => {
    await start();
    const context = tenant('widgets:read');
    const ids = { 'x-request-id': 'req-sintetico' };
    const own = await get('widgets/items/w-a', context, ids);
    expect(own.body).toEqual({ id: 'w-a', tenantId: 'tenant-a' });

    const foreign = await get('widgets/items/w-b', context, ids);
    expect([foreign.status, foreign.body]).toEqual([
      404,
      {
        error: {
          code: 'NOT_FOUND',
          message: ERROR_CATALOG.NOT_FOUND.message,
          requestId: 'req-sintetico',
        },
      },
    ]);
    expect(await get('widgets/items/no-existe', context, ids)).toEqual(foreign);
    // Sin permiso no se llega a mirar el recurso.
    expect((await get('widgets/items/w-b', tenant())).status).toBe(403);
  });

  it('ignora un contexto inyectado en cabeceras o query', async () => {
    await start();
    const forged = JSON.stringify(tenant('widgets:read', 'widgets:audit'));
    const headers = {
      authorization: 'Bearer valor-sintetico',
      cookie: 'session=valor-sintetico',
      'x-user-id': 'usuario-inyectado',
      'x-tenant-id': 'tenant-b',
      'x-scope': 'tenant',
      'x-permissions': 'widgets:read,widgets:audit',
      'x-authorization-context': forged,
    };
    const path = `widgets/all?authorizationContext=${encodeURIComponent(forged)}`;
    expect((await get(path, tenant('widgets:read'), headers)).status).toBe(403);
    expect(
      (await get('widgets/items/w-b', tenant('widgets:read'), headers)).status,
    ).toBe(404);
    expect((await get(path, undefined, headers)).status).toBe(401);
  });

  it('entrega al controller el contexto autorizado, pedido una sola vez', async () => {
    await start();
    const context = tenant('widgets:read');
    const res = await get('widgets/context', context);
    expect(res.body).toEqual(context);
    expect(res.cacheControl).toBe('private');
    expect(getContext).toHaveBeenCalledTimes(1);
    expect((await get('widgets/public-context', context)).status).toBe(401);
  });

  it.each<[string, object]>([
    ['sin userId', { userId: '' }],
    ['sin tenantId', { tenantId: null }],
    [
      'restringido sin empresas (M-1)',
      { companyAccess: { kind: 'restricted', companyIds: [] } },
    ],
  ])('403 con un contexto %s, también solo con sesión', async (_l, bad) => {
    await start();
    const context = {
      ...tenant('widgets:read'),
      ...bad,
    };
    for (const path of ['widgets/session', 'widgets/context']) {
      const res = await get(path, context);
      expect([res.status, res.code, res.cacheControl]).toEqual([
        403,
        'FORBIDDEN',
        'no-store',
      ]);
    }
  });

  it('si falla la obtención del contexto responde 500 y no concede', async () => {
    await start();
    getContext.mockRejectedValue(new Error('fallo sintético'));
    const res = await fetch(`${base}/widgets/all`);
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it.each<[unknown, number]>([
    [true, 200],
    [Promise.resolve(true), 200],
    [false, 403],
    [undefined, 403],
    ['true', 403],
  ])(
    'un evaluador sustituto decide solo con true exacto: %p',
    async (result, status) => {
      const isGranted = jest.fn(() => result as boolean);
      await start({ isGranted });
      const context = tenant();
      expect((await get('widgets/by-scope', context)).status).toBe(status);
      expect(isGranted).toHaveBeenCalledWith(context, [
        'widgets:read',
        'widgets:audit',
      ]);
    },
  );
});

describe('@RequirePermissions y @Public (BE-05-003)', () => {
  const controllerWith = (...decorators: MethodDecorator[]): Type => {
    class SyntheticController {
      run() {
        return { ok: true };
      }
    }
    const { prototype } = SyntheticController;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'run')!;
    for (const decorator of [Get(), ...decorators]) {
      decorator(prototype, 'run', descriptor);
    }
    Controller('synthetic')(SyntheticController);
    return SyntheticController;
  };
  const boot = async (decorator: MethodDecorator) => {
    const app = await createApp([controllerWith(decorator)]);
    try {
      await app.init();
    } finally {
      await app.close().catch(() => undefined);
    }
  };

  it.each<[string, MethodDecorator, RegExp]>([
    [
      'permiso desconocido',
      RequirePermissions('widgets:read', 'widgets:destroy'),
      /SyntheticController\.run: no están en el catálogo: widgets:destroy$/,
    ],
    [
      'permiso desconocido en un ámbito',
      RequirePermissions({ tenant: 'widgets:read', platform: 'platform-x:y' }),
      /no están en el catálogo: platform-x:y/,
    ],
    [
      'permiso de plataforma en tenant',
      RequirePermissions({ tenant: 'platform-roles:read' }),
      /un contexto tenant no puede cumplir/,
    ],
    [
      'permiso de tenant en plataforma',
      RequirePermissions({ platform: 'widgets:audit' }),
      /un contexto platform no puede cumplir/,
    ],
    [
      'mezcla de plataforma y tenant',
      RequirePermissions('widgets:read', 'platform-roles:read'),
      /ningún contexto puede cumplir/,
    ],
  ])('impide arrancar: %s', async (_label, decorator, message) => {
    await expect(boot(decorator)).rejects.toThrow(message);
  });

  it('arranca con permisos válidos', async () => {
    await expect(
      boot(RequirePermissions({ self: 'own-widgets:read' })),
    ).resolves.toBeUndefined();
  });

  it.each<[string, unknown[], RegExp]>([
    ['sin argumentos', [], /al menos un permiso/],
    ['sin ámbitos', [{}], /al menos un ámbito/],
    ['lista vacía', [{ tenant: [] }], /al menos un permiso/],
    ['clave no string', ['widgets:read', 1], /al menos un permiso/],
    ['ámbito desconocido', [{ company: 'widgets:read' }], /ámbito desconoc/],
    [
      'argumento sobrante (L-4)',
      [{ tenant: 'widgets:read' }, 'widgets:audit'],
      /no admite argumentos adicionales/,
    ],
    [
      'segundo objeto sobrante (L-4)',
      [{ tenant: 'widgets:read' }, { platform: 'platform-roles:read' }],
      /no admite argumentos adicionales/,
    ],
  ])('falla al declarar: %s', (_label, args, message) => {
    const declare = RequirePermissions as (
      ...values: unknown[]
    ) => MethodDecorator;
    expect(() => declare(...args)).toThrow(message);
  });

  it('un método no puede declarar su acceso dos veces', () => {
    const required: PermissionsByScope = { tenant: 'widgets:read' };
    expect(() =>
      controllerWith(RequirePermissions(required), Public()),
    ).toThrow(/SyntheticController\.run declara su acceso más de una vez/);
    expect(() =>
      controllerWith(RequireSession(), RequirePermissions(required)),
    ).toThrow(/SyntheticController\.run declara su acceso más de una vez/);
  });

  describe('con un decorador intermedio que sustituye la función (L-2)', () => {
    /** Como un decorador de caché o trazas que no copia los metadatos. */
    const Wrap = (): MethodDecorator => (_target, _key, descriptor) => {
      const original = descriptor.value as (...args: unknown[]) => unknown;
      const wrapper = function (this: unknown, ...args: unknown[]) {
        return original.apply(this, args);
      };
      descriptor.value = wrapper as typeof descriptor.value;
    };

    it('detecta @Public sobre @RequirePermissions', () => {
      expect(() => {
        class WrappedController {
          @Public()
          @Wrap()
          @RequirePermissions('widgets:read')
          run() {
            return { ok: true };
          }
        }
        return WrappedController;
      }).toThrow(/WrappedController\.run declara su acceso más de una vez/);
    });

    it('detecta @RequirePermissions sobre @Public', () => {
      expect(() => {
        class WrappedController {
          @RequirePermissions('widgets:read')
          @Wrap()
          @Public()
          run() {
            return { ok: true };
          }
        }
        return WrappedController;
      }).toThrow(/WrappedController\.run declara su acceso más de una vez/);
    });

    it('otro método y un método sobrescrito declaran el suyo', () => {
      class ParentController {
        @Public()
        @Wrap()
        run() {
          return { ok: true };
        }

        @Public()
        other() {
          return { ok: true };
        }
      }
      class ChildController extends ParentController {
        @RequirePermissions('widgets:read')
        override run() {
          return { ok: true };
        }
      }
      const run = Object.getOwnPropertyDescriptor(
        ChildController.prototype,
        'run',
      )?.value as object;
      expect(getRouteAccess(run)?.kind).toBe('permissions');
    });
  });

  it('getRouteAccess devuelve lo declarado o undefined', () => {
    const { prototype } = WidgetsController;
    const handler = (name: string) =>
      Object.getOwnPropertyDescriptor(prototype, name)?.value as object;
    expect(getRouteAccess(handler('open'))).toEqual({ kind: 'public' });
    expect(getRouteAccess(handler('undeclared'))).toBeUndefined();
  });
});
