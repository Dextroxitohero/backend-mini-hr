import type { INestApplication, LoggerService } from '@nestjs/common';
import type { OperationObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  AuthzModule,
  PermissionCatalog,
} from '@app/authz';
import type {
  AuthorizationContext,
  Permission,
  PermissionDefinition,
} from '@app/authz';
import {
  ERROR_CATALOG,
  HttpErrorFilter,
  requestContextMiddleware,
} from '@app/common';
import { applyApiVersioning, buildOpenApiDocument } from '../../openapi';
import { RbacModule } from './rbac.module';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

// Un permiso sintético por ámbito que 05-rbac no cubre por sí solo.
const WIDGETS_PERMISSIONS: PermissionDefinition[] = [
  { key: 'widgets:read', scope: 'company', description: 'Ver widgets' },
  { key: 'own-widgets:read', scope: 'self', description: 'Ver mis widgets' },
];

const tenantContext = (
  permissions: string[],
  scope: 'tenant' | 'self' = 'tenant',
): AuthorizationContext => ({
  userId: 'usuario-sintetico',
  scope,
  tenantId: 'tenant-sintetico',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions,
});

const platformContext = (permissions: string[]): AuthorizationContext => ({
  userId: 'usuario-sintetico',
  scope: 'platform',
  tenantId: null,
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions,
});

/** Intentos del cliente de declarar su propia identidad y permisos. */
const INJECTED_HEADERS = {
  authorization: 'Bearer valor-sintetico',
  cookie: 'session=valor-sintetico',
  'x-user-id': 'usuario-inyectado',
  'x-tenant-id': 'tenant-inyectado',
  'x-scope': 'platform',
  'x-permissions': 'permissions:read,platform-permissions:read',
  'x-authorization-context': JSON.stringify(
    platformContext(['platform-permissions:read']),
  ),
};

/** `context` undefined: adaptador de runtime por defecto, sin sustituir. */
async function createApp(
  context?: AuthorizationContext,
): Promise<INestApplication> {
  const builder = Test.createTestingModule({
    imports: [RbacModule.forRoot({ permissions: [WIDGETS_PERMISSIONS] })],
  });
  if (context) {
    builder.overrideProvider(AUTHORIZATION_CONTEXT_PROVIDER).useValue({
      getContext: () => Promise.resolve(context),
    });
  }
  const app = (await builder.compile()).createNestApplication({
    logger: false,
  });
  // Mismo orden de capas que `main.ts`.
  app.use(requestContextMiddleware(silentLogger));
  applyApiVersioning(app);
  app.useGlobalFilters(new HttpErrorFilter(silentLogger));
  await app.listen(0, '127.0.0.1');
  return app;
}

async function getPermissions(
  context?: AuthorizationContext,
  headers: Record<string, string> = {},
) {
  const app = await createApp(context);
  try {
    const res = await fetch(`${await app.getUrl()}/api/v1/permissions`, {
      headers: { 'x-request-id': 'req-sintetico', ...headers },
    });
    return {
      status: res.status,
      cacheControl: res.headers.get('cache-control'),
      body: (await res.json()) as unknown,
    };
  } finally {
    await app.close();
  }
}

const envelope = (code: 'UNAUTHENTICATED' | 'FORBIDDEN') => ({
  error: {
    code,
    message: ERROR_CATALOG[code].message,
    requestId: 'req-sintetico',
  },
});

const keysOf = (body: unknown) =>
  (body as { items: Permission[] }).items.map((p) => p.key);

const TENANT_KEYS = [
  'audit:read',
  'own-widgets:read',
  'permissions:read',
  'role-assignments:create',
  'role-assignments:delete',
  'role-assignments:read',
  'roles:create',
  'roles:delete',
  'roles:read',
  'roles:update',
  'widgets:read',
];

describe('GET /api/v1/permissions (BE-05-002)', () => {
  it('en tenant devuelve los permisos tenant, company y self, ordenados', async () => {
    const res = await getPermissions(tenantContext(['permissions:read']));
    expect(res.status).toBe(200);
    expect(res.cacheControl).toBe('no-store');
    expect(Object.keys(res.body as object)).toEqual(['items']);
    expect(keysOf(res.body)).toEqual(TENANT_KEYS);
    expect((res.body as { items: Permission[] }).items).toContainEqual({
      key: 'roles:read',
      resource: 'roles',
      action: 'read',
      scope: 'tenant',
      description: 'Ver roles del tenant',
    });
  });

  it('en plataforma devuelve solo los permisos de plataforma', async () => {
    const res = await getPermissions(
      platformContext(['platform-permissions:read']),
    );
    expect(res.status).toBe(200);
    expect(keysOf(res.body)).toEqual([
      'platform-permissions:read',
      'platform-roles:read',
    ]);
  });

  it('sin sesión (adaptador por defecto) responde 401 con envelope', async () => {
    const res = await getPermissions();
    expect(res.status).toBe(401);
    expect(res.cacheControl).toBe('no-store');
    expect(res.body).toEqual(envelope('UNAUTHENTICATED'));
  });

  it('ignora un contexto inyectado en cabeceras: sigue en 401', async () => {
    const res = await getPermissions(undefined, INJECTED_HEADERS);
    expect(res.status).toBe(401);
    expect(res.cacheControl).toBe('no-store');
    expect(res.body).toEqual(envelope('UNAUTHENTICATED'));
  });

  it('las cabeceras no elevan ni cambian el ámbito de una sesión', async () => {
    const denied = await getPermissions(tenantContext([]), INJECTED_HEADERS);
    expect(denied.status).toBe(403);
    const allowed = await getPermissions(
      tenantContext(['permissions:read']),
      INJECTED_HEADERS,
    );
    expect(keysOf(allowed.body)).toEqual(TENANT_KEYS);
  });

  it.each<[string, AuthorizationContext]>([
    ['tenant sin permisos', tenantContext([])],
    ['tenant con otro permiso', tenantContext(['roles:read'])],
    [
      'tenant con el permiso de plataforma',
      tenantContext(['platform-permissions:read']),
    ],
    [
      'plataforma con el permiso de tenant',
      platformContext(['permissions:read']),
    ],
    ['permiso inexistente', tenantContext(['permissions:*'])],
    ['ámbito self', tenantContext(['permissions:read'], 'self')],
  ])('403 con envelope: %s', async (_label, context) => {
    const res = await getPermissions(context);
    expect(res.status).toBe(403);
    expect(res.cacheControl).toBe('no-store');
    expect(res.body).toEqual(envelope('FORBIDDEN'));
  });

  it.each<[string, Record<string, unknown>]>([
    [
      'sonda de QA: scope heredado y permissions [undefined]',
      { scope: 'constructor', permissions: [undefined] },
    ],
    ['scope heredado', { scope: 'constructor' }],
    ['scope desconocido', { scope: 'global' }],
    ['scope ausente', { scope: undefined }],
    ['scope como array', { scope: ['tenant'] }],
    ['permissions con undefined', { permissions: [undefined] }],
    [
      'permissions con el permiso y un elemento no string',
      { permissions: ['permissions:read', 1] },
    ],
    [
      'permissions con un hueco (N-3)',
      // eslint-disable-next-line no-sparse-arrays
      { permissions: [, 'permissions:read'] },
    ],
    ['permissions con arrays', { permissions: [['permissions:read']] }],
    ['permissions como string', { permissions: 'permissions:read' }],
    ['permissions ausente', { permissions: undefined }],
  ])('403 con un contexto fuera de tipo: %s', async (_label, override) => {
    const res = await getPermissions({
      ...tenantContext(['permissions:read']),
      ...override,
    });
    expect(res.status).toBe(403);
    expect(res.cacheControl).toBe('no-store');
    expect(res.body).toEqual(envelope('FORBIDDEN'));
  });

  describe('un solo catálogo por aplicación', () => {
    const options = (key: string) => ({
      permissions: [
        [{ key, scope: 'tenant' as const, description: 'Sintético' }],
      ],
    });

    it.each([
      [
        'RbacModule y AuthzModule',
        () => [RbacModule.forRoot(), AuthzModule.forRoot(options('bbb:read'))],
      ],
      [
        'dos RbacModule',
        () => [
          RbacModule.forRoot(options('aaa:read')),
          RbacModule.forRoot(options('bbb:read')),
        ],
      ],
    ])('no arranca con dos registros: %s', async (_label, imports) => {
      await expect(
        Test.createTestingModule({ imports: imports() }).compile(),
      ).rejects.toThrow(/AuthzModule está registrado 2 veces/);
    });

    it('el endpoint y app.get(PermissionCatalog) ven el mismo', async () => {
      const app = await createApp(tenantContext(['permissions:read']));
      try {
        const res = await fetch(`${await app.getUrl()}/api/v1/permissions`);
        const visible = app
          .get(PermissionCatalog)
          .list(['tenant', 'company', 'self']);
        expect(keysOf(await res.json())).toEqual(visible.map((p) => p.key));
      } finally {
        await app.close();
      }
    });
  });

  it('el documento OpenAPI declara la ruta y la forma de Permission', async () => {
    const app = await createApp();
    try {
      const operation = buildOpenApiDocument(app).paths['/permissions']
        ?.get as OperationObject;
      expect(operation.responses['200']).toMatchObject({
        content: {
          'application/json': {
            schema: {
              required: ['items'],
              properties: {
                items: {
                  items: {
                    required: [
                      'key',
                      'resource',
                      'action',
                      'scope',
                      'description',
                    ],
                  },
                },
              },
            },
          },
        },
      });
    } finally {
      await app.close();
    }
  });
});
