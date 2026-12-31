import type { LoggerService } from '@nestjs/common';
import type { OperationObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import {
  AuthorizationIdentityProvider,
  RoleAssignmentReadRepository,
  RoleReadRepository,
} from '@app/authz';
import type {
  AuthorizationContext,
  AuthorizationIdentity,
  RoleRecord,
} from '@app/authz';
import { HttpErrorFilter } from '@app/common';
import { buildOpenApiDocument } from '../../openapi';
import { PermissionsController } from './permissions.controller';
import { RbacModule } from './rbac.module';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const IDENTITY: AuthorizationIdentity = {
  userId: 'usuario-a',
  membershipId: 'membresia-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
};

const role = (overrides: Partial<RoleRecord> = {}): RoleRecord => ({
  id: 'rol-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  name: 'Lector',
  type: 'custom',
  active: true,
  permissionKeys: ['permissions:read'],
  ...overrides,
});

interface SessionOptions {
  /** `undefined`: el adaptador de runtime, sin sesión. */
  readonly identity?: unknown;
  /** Sin roles, los puertos de runtime, sin persistencia. */
  readonly records?: RoleRecord[];
  readonly headers?: Record<string, string>;
}

/** Aplicación con esa sesión y esos roles, todos asignados a la membresía. */
async function createApp({ identity, records }: SessionOptions) {
  const builder = Test.createTestingModule({ imports: [RbacModule.forRoot()] });
  if (identity !== undefined) {
    builder
      .overrideProvider(AuthorizationIdentityProvider)
      .useValue({ getIdentity: () => Promise.resolve(identity) });
  }
  if (records) {
    // Devuelven el rol sin filtrar: decide el resolutor.
    builder
      .overrideProvider(RoleReadRepository)
      .useValue({ findByIds: () => Promise.resolve(records) })
      .overrideProvider(RoleAssignmentReadRepository)
      .useValue({
        findByMembership: (tenantId: string | null) =>
          Promise.resolve(
            records.map(({ id }) => ({
              membershipId: 'membresia-a',
              roleId: id,
              tenantId,
            })),
          ),
      });
  }
  const app = (await builder.compile()).createNestApplication({
    logger: false,
  });
  app.useGlobalFilters(new HttpErrorFilter(silentLogger));
  return app;
}

async function get(path: string, options: SessionOptions) {
  const app = await createApp(options);
  try {
    await app.listen(0, '127.0.0.1');
    const res = await fetch(`${await app.getUrl()}/${path}`, {
      headers: options.headers,
    });
    const body = (await res.json()) as { error?: { code: string } };
    return {
      body,
      summary: [res.status, body.error?.code, res.headers.get('cache-control')],
    };
  } finally {
    await app.close();
  }
}

/** `GET /permissions` con sesión; sin `record`, con los puertos de runtime. */
const getPermissions = async (record?: RoleRecord) =>
  (
    await get('permissions', {
      identity: IDENTITY,
      records: record && [record],
    })
  ).summary;

describe('GET /permissions con permisos calculados de los roles (BE-05-004)', () => {
  it('200 si un rol activo de la membresía da el permiso', async () => {
    expect(await getPermissions(role())).toEqual([200, undefined, 'no-store']);
  });

  it.each<[string, Partial<RoleRecord>]>([
    ['inactivo', { active: false }],
    ['de otro tenant', { tenantId: 'tenant-b' }],
    ['de plataforma', { scope: 'platform', tenantId: null }],
    ['sin el permiso', { permissionKeys: ['roles:read'] }],
  ])('403 con un rol %s', async (_label, overrides) => {
    expect(await getPermissions(role(overrides))).toEqual([
      403,
      'FORBIDDEN',
      'no-store',
    ]);
  });

  it('503 con sesión y sin adaptador de persistencia', async () => {
    expect(await getPermissions()).toEqual([
      503,
      'SERVICE_UNAVAILABLE',
      'no-store',
    ]);
  });
});

describe('GET /permissions/effective (contracts/API.md §11.1, §11.2)', () => {
  const effective = (options: SessionOptions) =>
    get('permissions/effective', options);
  const OK = [200, undefined, 'no-store'];

  it('200 con la forma exacta del contrato y los roles que aportan', async () => {
    const { summary, body } = await effective({
      identity: {
        ...IDENTITY,
        companyAccess: { kind: 'restricted', companyIds: ['e-2', 'e-1'] },
      },
      records: [
        role({ permissionKeys: ['roles:read', 'platform-roles:read'] }),
        role({
          id: 'rol-s',
          name: 'Administrador',
          type: 'system',
          permissionKeys: ['roles:update'],
        }),
        role({ id: 'rol-inactivo', active: false }),
        role({ id: 'rol-ajeno', tenantId: 'tenant-b' }),
      ],
    });
    expect(summary).toEqual(OK);
    expect(body).toEqual({
      userId: 'usuario-a',
      scope: 'tenant',
      tenantId: 'tenant-a',
      companyIds: ['e-1', 'e-2'],
      roles: [
        { id: 'rol-a', name: 'Lector', type: 'custom' },
        { id: 'rol-s', name: 'Administrador', type: 'system' },
      ],
      permissions: ['roles:read', 'roles:update'],
    });
  });

  it.each<[string, object, Partial<RoleRecord>, object]>([
    [
      'tenant sin restricción de empresa y sin permisos',
      {},
      { permissionKeys: [] },
      { scope: 'tenant', companyIds: [], roles: [], permissions: [] },
    ],
    [
      'plataforma',
      { scope: 'platform', tenantId: null },
      {
        scope: 'platform',
        tenantId: null,
        permissionKeys: ['platform-roles:read', 'roles:read'],
      },
      {
        scope: 'platform',
        tenantId: null,
        companyIds: [],
        permissions: ['platform-roles:read'],
      },
    ],
    [
      'self, sin permisos de tenant',
      { scope: 'self' },
      {},
      { scope: 'self', tenantId: 'tenant-a', roles: [], permissions: [] },
    ],
  ])('200 sin exigir un permiso: %s', async (_l, identity, record, body) => {
    const res = await effective({
      identity: { ...IDENTITY, ...identity },
      records: [role(record)],
    });
    expect(res.summary).toEqual(OK);
    expect(res.body).toMatchObject(body);
  });

  it('401 sin sesión, aunque el cliente declare una', async () => {
    const { summary } = await effective({
      records: [role()],
      headers: {
        authorization: 'Bearer valor-sintetico',
        'x-user-id': 'usuario-a',
        'x-tenant-id': 'tenant-a',
      },
    });
    expect(summary).toEqual([401, 'UNAUTHENTICATED', 'no-store']);
  });

  it('503 con sesión y sin adaptador de persistencia', async () => {
    const { summary } = await effective({ identity: IDENTITY });
    expect(summary).toEqual([503, 'SERVICE_UNAVAILABLE', 'no-store']);
  });

  it('403 con una membresía restringida sin empresas, en toda ruta (M-1)', async () => {
    const options = {
      identity: {
        ...IDENTITY,
        companyAccess: { kind: 'restricted', companyIds: [] },
      },
      records: [role()],
    };
    for (const path of ['permissions/effective', 'permissions']) {
      const { summary } = await get(path, options);
      expect(summary).toEqual([403, 'FORBIDDEN', 'no-store']);
    }
  });

  it('el controller solo expone los campos del contrato', () => {
    const context = {
      userId: 'usuario-a',
      scope: 'tenant',
      tenantId: 'tenant-a',
      membershipId: 'membresia-a',
      companyAccess: { kind: 'unrestricted' },
      roles: [{ id: 'rol-a', name: 'A', type: 'custom', active: true }],
      permissions: ['roles:read'],
    } as unknown as AuthorizationContext;
    const controller = new PermissionsController({} as never);
    expect(controller.effective(context)).toEqual({
      userId: 'usuario-a',
      scope: 'tenant',
      tenantId: 'tenant-a',
      companyIds: [],
      roles: [{ id: 'rol-a', name: 'A', type: 'custom' }],
      permissions: ['roles:read'],
    });
  });

  it('el documento OpenAPI declara la forma de la respuesta', async () => {
    const app = await createApp({});
    try {
      await app.init();
      const operation = buildOpenApiDocument(app).paths[
        '/permissions/effective'
      ]?.get as OperationObject;
      expect(operation.responses['200']).toMatchObject({
        content: {
          'application/json': {
            schema: {
              required: [
                'userId',
                'scope',
                'tenantId',
                'companyIds',
                'roles',
                'permissions',
              ],
              properties: {
                scope: { enum: ['platform', 'tenant', 'self'] },
                tenantId: { nullable: true },
                roles: { items: { required: ['id', 'name', 'type'] } },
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
