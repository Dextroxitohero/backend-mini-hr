import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OperationObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { AUTHORIZATION_CONTEXT_PROVIDER } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { ERROR_CATALOG } from '@app/common';
import { configureHttpApp } from '../../../http-app';
import { buildOpenApiDocument } from '../../../openapi';
import { AuditSink, LogAuditSink } from '@app/audit';
import { RBAC_ERRORS } from '../domain/rbac-errors';
import { roleNameKey } from '../domain/role-name';
import { RbacModule } from '../rbac.module';
import { tenantIdOf } from './role-write';
import { RoleRepository, RoleUsageRepository } from './role.repository';
import type {
  RoleChanges,
  RoleData,
  RoleDetail,
  RoleListQuery,
  RoleSummary,
} from './role.repository';
import { UnavailableRoleStore } from './unavailable-role-store';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const NOW = new Date('2026-06-01T12:30:00.000Z');

const role = (id: string, overrides: Partial<RoleDetail> = {}): RoleDetail => ({
  id,
  scope: 'tenant',
  tenantId: 'tenant-a',
  name: `Rol ${id}`,
  description: null,
  type: 'custom',
  permissionKeys: ['roles:read'],
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  ...overrides,
});

/**
 * Adaptador en memoria de los dos puertos. Solo existe en este archivo: en
 * runtime responde `UnavailableRoleStore`.
 */
class InMemoryRoles implements RoleRepository, RoleUsageRepository {
  roles: RoleDetail[] = [];
  /** Ids de rol asignados, por tenant. */
  assigned: { tenantId: string; roleId: string }[] = [];
  /** Tenant que recibió cada llamada. */
  readonly tenants: (string | null)[] = [];
  /** Simula un adaptador que olvida filtrar por tenant. */
  leaky = false;
  /** Se ejecuta justo antes de escribir: otra petición que se adelanta. */
  beforeWrite: () => void = () => undefined;

  reset(): void {
    this.roles = [];
    this.assigned = [];
    this.tenants.length = 0;
    this.leaky = false;
    this.beforeWrite = () => undefined;
  }

  private in(tenantId: string | null): RoleDetail[] {
    this.tenants.push(tenantId);
    return this.roles.filter((r) => this.leaky || r.tenantId === tenantId);
  }

  private isTaken(tenantId: string, nameKey: string, exceptId?: string) {
    return this.in(tenantId).some(
      (r) => r.id !== exceptId && roleNameKey(r.name) === nameKey,
    );
  }

  findById(tenantId: string | null, roleId: string) {
    return Promise.resolve(
      this.in(tenantId).find(({ id }) => id === roleId) ?? null,
    );
  }

  list(tenantId: string | null, query: RoleListQuery): Promise<RoleSummary[]> {
    const sign = query.descending ? -1 : 1;
    const position = (r: RoleDetail): [string, string] => [
      query.sortBy === 'name' ? roleNameKey(r.name) : r.createdAt.toISOString(),
      r.id,
    ];
    const compare = (a: [string, string], b: [string, string]) =>
      sign * (order(a[0], b[0]) || order(a[1], b[1]));
    const { after } = query;
    return Promise.resolve(
      this.in(tenantId)
        .filter((r) => !query.type || r.type === query.type)
        .filter(
          (r) => !after || compare(position(r), [after.key, after.id]) > 0,
        )
        .sort((a, b) => compare(position(a), position(b)))
        .slice(0, query.limit)
        // Deja `permissionKeys` puesto: la respuesta no debe copiarlo.
        .map((r) => ({ ...r, permissionCount: r.permissionKeys.length })),
    );
  }

  create(tenantId: string, data: RoleData) {
    this.beforeWrite();
    if (this.isTaken(tenantId, data.nameKey)) {
      return Promise.resolve({ status: 'name_taken' } as const);
    }
    const created = role('nuevo', {
      tenantId,
      name: data.name,
      description: data.description,
      permissionKeys: data.permissionKeys,
      createdAt: NOW,
      updatedAt: NOW,
    });
    this.roles.push(created);
    return Promise.resolve({ status: 'created', role: created } as const);
  }

  update(tenantId: string, roleId: string, changes: RoleChanges) {
    this.beforeWrite();
    const current = this.in(tenantId).find(({ id }) => id === roleId);
    if (!current) return Promise.resolve({ status: 'not_found' } as const);
    if (
      changes.naming &&
      this.isTaken(tenantId, changes.naming.nameKey, roleId)
    ) {
      return Promise.resolve({ status: 'name_taken' } as const);
    }
    const updated: RoleDetail = {
      ...current,
      name: changes.naming?.name ?? current.name,
      description:
        changes.description === undefined
          ? current.description
          : changes.description,
      updatedAt: NOW,
    };
    this.roles = this.roles.map((r) => (r === current ? updated : r));
    return Promise.resolve({ status: 'updated', role: updated } as const);
  }

  delete(tenantId: string, roleId: string) {
    this.beforeWrite();
    const current = this.in(tenantId).find(({ id }) => id === roleId);
    if (!current) return Promise.resolve('not_found' as const);
    if (this.isAssigned(tenantId, roleId)) {
      return Promise.resolve('in_use' as const);
    }
    this.roles = this.roles.filter((r) => r !== current);
    return Promise.resolve('deleted' as const);
  }

  hasAssignments(tenantId: string, roleId: string) {
    this.tenants.push(tenantId);
    return Promise.resolve(this.isAssigned(tenantId, roleId));
  }

  private isAssigned(tenantId: string, roleId: string) {
    return this.assigned.some(
      (a) => a.tenantId === tenantId && a.roleId === roleId,
    );
  }
}

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const ACTOR: AuthorizationContext = {
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions: ['roles:read', 'roles:create', 'roles:update', 'roles:delete'],
};
const RESTRICTED: AuthorizationContext = {
  ...ACTOR,
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
};
const PLATFORM: AuthorizationContext = {
  ...ACTOR,
  scope: 'platform',
  tenantId: null,
  companyAccess: { kind: 'unrestricted' },
  permissions: ['platform-roles:read'],
};

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
interface Result {
  readonly status: number;
  readonly body: unknown;
  readonly cacheControl: string | null;
}

/** App con la configuración HTTP real; `store` undefined deja el de runtime. */
async function startApp(
  getContext: () => AuthorizationContext | null,
  store?: InMemoryRoles,
  record?: AuditSink['record'],
) {
  const builder = Test.createTestingModule({
    imports: [RbacModule.forRoot()],
  })
    .overrideProvider(AUTHORIZATION_CONTEXT_PROVIDER)
    .useValue({ getContext: () => Promise.resolve(getContext()) });
  if (store) {
    builder.overrideProvider(RoleRepository).useValue(store);
    builder.overrideProvider(RoleUsageRepository).useValue(store);
  }
  if (record) builder.overrideProvider(AuditSink).useValue({ record });
  const app = (
    await builder.compile()
  ).createNestApplication<NestExpressApplication>({ logger: false });
  configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api/v1/roles`;
  const call = async (
    method: Method,
    path = '',
    body?: unknown,
    headers: Record<string, string> = { 'content-type': 'application/json' },
  ): Promise<Result> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'x-request-id': 'req-1', ...headers },
      body:
        body === undefined || typeof body === 'string'
          ? body
          : JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
      cacheControl: res.headers.get('cache-control'),
    };
  };
  return { app, call };
}

const envelope = (
  code: keyof typeof ERROR_CATALOG | keyof typeof RBAC_ERRORS,
  details?: object[],
) => {
  const { status, message } = { ...ERROR_CATALOG, ...RBAC_ERRORS }[code];
  return {
    status,
    body: {
      error: { code, message, requestId: 'req-1', ...(details && { details }) },
    },
    cacheControl: 'no-store',
  };
};
const invalid = (...issues: [field: string, issue: string][]) =>
  envelope(
    'VALIDATION_FAILED',
    issues.map(([field, issue]) => ({ field, issue })),
  );

/** Cada endpoint con `{roleId}` y con un cuerpo válido. */
const BY_ID: [Method, body: unknown][] = [
  ['GET', undefined],
  ['PATCH', { name: 'Otro nombre' }],
  ['DELETE', undefined],
];
const WRITES_BY_ID = BY_ID.filter(([method]) => method !== 'GET');
const ACTIONS = { PATCH: 'role.update', DELETE: 'role.delete' } as const;

describe('/api/v1/roles (BE-05-005)', () => {
  let context: AuthorizationContext | null;
  const store = new InMemoryRoles();
  const record = jest.fn<Promise<void>, unknown[]>();
  let app: NestExpressApplication;
  let call: Awaited<ReturnType<typeof startApp>>['call'];

  beforeAll(async () => {
    ({ app, call } = await startApp(() => context, store, record));
  });
  afterAll(() => app.close());
  beforeEach(() => {
    context = ACTOR;
    jest.restoreAllMocks();
    store.reset();
    record.mockReset().mockResolvedValue(undefined);
  });

  const audited = (event: object) => [
    [
      {
        actor: { type: 'user', id: 'usuario-a' },
        tenantId: 'tenant-a',
        requestId: 'req-1',
        resourceType: 'role',
        ...event,
      },
    ],
  ];

  describe('operaciones permitidas', () => {
    it('crea un rol, lo audita y lo devuelve en el detalle', async () => {
      const created = await call('POST', '', {
        name: '  Supervisor de sede ',
        description: 'Turno de noche',
        permissionKeys: ['roles:read', 'roles:update', 'roles:read'],
      });
      const expected = {
        id: 'nuevo',
        name: 'Supervisor de sede',
        description: 'Turno de noche',
        type: 'custom',
        scope: 'tenant',
        tenantId: 'tenant-a',
        permissionKeys: ['roles:read', 'roles:update'],
        permissionCount: 2,
        createdAt: '2026-06-01T12:30:00.000Z',
        updatedAt: '2026-06-01T12:30:00.000Z',
      };
      expect(created).toEqual({
        status: 201,
        body: expected,
        cacheControl: 'no-store',
      });
      expect(await call('GET', '/nuevo')).toEqual({
        status: 200,
        body: expected,
        cacheControl: 'no-store',
      });
      expect(record.mock.calls).toEqual(
        audited({
          action: 'role.create',
          resourceId: 'nuevo',
          outcome: 'succeeded',
        }),
      );
    });

    it.each([{ name: 'Vacío' }, { name: 'Vacío', description: null }])(
      'crea sin permisos ni descripción: %j',
      async (body) => {
        const { status, body: created } = await call('POST', '', body);
        expect(status).toBe(201);
        expect(created).toMatchObject({
          permissionKeys: [],
          permissionCount: 0,
        });
        expect(created).not.toHaveProperty('description');
      },
    );

    it('edita solo los campos enviados y lo audita', async () => {
      store.roles = [role('r-1', { description: 'Antes' })];
      const renamed = await call('PATCH', '/r-1', { name: ' Nuevo ' });
      expect(renamed).toMatchObject({
        status: 200,
        cacheControl: 'no-store',
        body: {
          name: 'Nuevo',
          description: 'Antes',
          permissionKeys: ['roles:read'],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-06-01T12:30:00.000Z',
        },
      });
      expect(record.mock.calls).toEqual(
        audited({
          action: 'role.update',
          resourceId: 'r-1',
          outcome: 'succeeded',
          changes: [{ field: 'name', change: 'updated' }],
        }),
      );

      const cleared = await call('PATCH', '/r-1', { description: null });
      expect(cleared.body).toMatchObject({ name: 'Nuevo' });
      expect(cleared.body).not.toHaveProperty('description');
    });

    it.each<[string | null, object, [field: string, change: string][]]>([
      ['Antes', { description: 'Después' }, [['description', 'updated']]],
      ['Antes', { description: null }, [['description', 'unset']]],
      [null, { description: 'Después' }, [['description', 'set']]],
      [
        null,
        { name: 'Nuevo', description: 'Después' },
        [
          ['name', 'updated'],
          ['description', 'set'],
        ],
      ],
      // Repite lo que ya tenía: se guarda, pero ningún campo cambia.
      ['Antes', { name: 'Actual', description: 'Antes' }, []],
      [null, { description: null }, []],
    ])(
      'con la descripción %j, PATCH %j audita %j, sin valores (BE-12-002)',
      async (description, body, changes) => {
        store.roles = [role('r-1', { name: 'Actual', description })];
        expect((await call('PATCH', '/r-1', body)).status).toBe(200);
        expect(record.mock.calls).toEqual(
          audited({
            action: 'role.update',
            resourceId: 'r-1',
            outcome: 'succeeded',
            changes: changes.map(([field, change]) => ({ field, change })),
          }),
        );
      },
    );

    it('un PATCH vacío no guarda ni audita nada', async () => {
      store.roles = [role('r-1')];
      const res = await call('PATCH', '/r-1', {});
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ updatedAt: '2026-01-01T00:00:00.000Z' });
      expect(record).not.toHaveBeenCalled();
    });

    it('elimina un rol sin asignaciones y lo audita', async () => {
      store.roles = [role('r-1')];
      // El mismo id asignado en otro tenant no cuenta.
      store.assigned = [{ tenantId: 'tenant-b', roleId: 'r-1' }];
      expect(await call('DELETE', '/r-1')).toEqual({
        status: 204,
        body: undefined,
        cacheControl: 'no-store',
      });
      expect(store.roles).toEqual([]);
      expect(record.mock.calls).toEqual(
        audited({
          action: 'role.delete',
          resourceId: 'r-1',
          outcome: 'succeeded',
        }),
      );
    });

    it('un actor restringido a empresas sí puede leer', async () => {
      context = RESTRICTED;
      store.roles = [role('r-1')];
      expect((await call('GET')).status).toBe(200);
      expect((await call('GET', '/r-1')).status).toBe(200);
    });

    it('un cambio guardado se responde aunque falle la auditoría', async () => {
      record.mockRejectedValue(new Error('sink caído'));
      expect((await call('POST', '', { name: 'Rol' })).status).toBe(201);
    });
  });

  describe('aislamiento por tenant', () => {
    it.each(BY_ID)(
      '%s de un rol de otro tenant responde como si no existiera',
      async (method, body) => {
        store.roles = [
          role('r-b', { tenantId: 'tenant-b' }),
          role('s-b', { tenantId: 'tenant-b', type: 'system' }),
          role('p', { scope: 'platform', tenantId: null, type: 'system' }),
        ];
        const before = [...store.roles];
        const missing = envelope('NOT_FOUND');
        expect(await call(method, '/no-existe', body)).toEqual(missing);
        // Con un actor restringido tampoco es 422: lo revelaría (L-3).
        for (const actor of [ACTOR, RESTRICTED]) {
          context = actor;
          for (const id of ['r-b', 's-b', 'p']) {
            expect(await call(method, `/${id}`, body)).toEqual(missing);
          }
        }
        expect(store.roles).toEqual(before);
        expect(new Set(store.tenants)).toEqual(new Set(['tenant-a']));
      },
    );

    it.each(BY_ID)(
      '%s: segunda barrera si el repositorio no filtra por tenant',
      async (method, body) => {
        store.leaky = true;
        store.roles = [
          role('r-b', { tenantId: 'tenant-b' }),
          role('p', { scope: 'platform', tenantId: null, type: 'system' }),
        ];
        const before = [...store.roles];
        for (const actor of [ACTOR, RESTRICTED]) {
          context = actor;
          for (const id of ['r-b', 'p']) {
            expect(await call(method, `/${id}`, body)).toEqual(
              envelope('NOT_FOUND'),
            );
          }
        }
        expect(store.roles).toEqual(before);
        const denied = method in ACTIONS ? 4 : 0;
        expect(record).toHaveBeenCalledTimes(denied);
        for (let nth = 1; nth <= denied; nth++) {
          expect(record).toHaveBeenNthCalledWith(
            nth,
            expect.objectContaining({
              reason: 'out_of_scope',
              tenantId: 'tenant-a',
            }),
          );
        }
      },
    );

    it('la lista solo trae roles del tenant, y ninguno si se cuela uno ajeno', async () => {
      store.roles = [
        role('r-a'),
        role('r-b', { tenantId: 'tenant-b' }),
        role('p', { scope: 'platform', tenantId: null }),
      ];
      expect((await call('GET')).body).toMatchObject({
        items: [{ id: 'r-a' }],
      });
      expect(store.tenants).toEqual(['tenant-a']);
      store.leaky = true;
      expect(await call('GET')).toEqual(envelope('NOT_FOUND'));
    });

    it.each([0, 1, 2])(
      'la lista se anula con el rol ajeno en la posición %i',
      async (position) => {
        store.leaky = true;
        // Por nombre: r-0, r-1 y r-2.
        store.roles = [0, 1, 2].map((i) =>
          role(`r-${i}`, i === position ? { tenantId: 'tenant-b' } : {}),
        );
        expect(await call('GET')).toEqual(envelope('NOT_FOUND'));
      },
    );

    it.each(BY_ID)(
      '%s: un id con caracteres de control es 404 sin llegar al puerto',
      async (method, body) => {
        for (const id of ['%00', 'r-1%00', 'r%0A1', 'r%1F1', 'r-1%7F']) {
          expect(await call(method, `/${id}`, body)).toEqual(
            envelope('NOT_FOUND'),
          );
        }
        expect(store.tenants).toEqual([]);
        // Los demás caracteres sí llegan.
        await call(method, '/r%20%C2%80', body);
        expect(store.tenants).toEqual(['tenant-a']);
      },
    );

    it('crea en el tenant del contexto, y el cuerpo no puede cambiarlo', async () => {
      expect(
        await call('POST', '', { name: 'Rol', tenantId: 'tenant-b' }),
      ).toEqual(invalid(['tenantId', 'unknown_field']));
      expect(store.roles).toEqual([]);
      await call('POST', '', { name: 'Rol' });
      expect(store.roles[0].tenantId).toBe('tenant-a');
    });

    it('en plataforma lee solo los roles de plataforma', async () => {
      context = PLATFORM;
      store.roles = [
        role('r-a'),
        role('p', { scope: 'platform', tenantId: null, type: 'system' }),
      ];
      expect((await call('GET')).body).toMatchObject({
        items: [{ id: 'p', scope: 'platform', tenantId: null }],
      });
      expect((await call('GET', '/p')).status).toBe(200);
      expect(await call('GET', '/r-a')).toEqual(envelope('NOT_FOUND'));
    });
  });

  describe('permiso de la ruta', () => {
    const ROUTES: [Method, string, string, body: unknown][] = [
      ['GET', '', 'roles:read', undefined],
      ['GET', '/r-1', 'roles:read', undefined],
      ['POST', '', 'roles:create', { name: 'Rol' }],
      ['PATCH', '/r-1', 'roles:update', { name: 'Rol' }],
      ['DELETE', '/r-1', 'roles:delete', undefined],
    ];

    it.each(ROUTES)(
      '%s %s exige exactamente %s',
      async (method, path, permission, body) => {
        store.roles = [role('r-1')];
        const forbidden = envelope('FORBIDDEN');
        const denied: AuthorizationContext[] = [
          // Todos los demás permisos, menos el de la ruta.
          {
            ...ACTOR,
            permissions: ACTOR.permissions.filter((key) => key !== permission),
          },
          { ...ACTOR, scope: 'self', tenantId: 'tenant-a' },
          // Un permiso de tenant no vale en plataforma.
          { ...PLATFORM, permissions: ACTOR.permissions },
          { ...ACTOR, permissions: ['platform-roles:read'] },
        ];
        for (const actor of denied) {
          context = actor;
          expect(await call(method, path, body)).toEqual(forbidden);
        }
        context = null;
        expect(await call(method, path, body)).toEqual(
          envelope('UNAUTHENTICATED'),
        );
        expect(store.tenants).toEqual([]);

        context = { ...ACTOR, permissions: [permission] };
        expect((await call(method, path, body)).status).toBeLessThan(300);
      },
    );

    it('los roles de plataforma son de solo lectura: 403', async () => {
      context = PLATFORM;
      store.roles = [role('p', { scope: 'platform', tenantId: null })];
      const forbidden = envelope('FORBIDDEN');
      expect(await call('POST', '', { name: 'Rol' })).toEqual(forbidden);
      for (const [method, body] of WRITES_BY_ID) {
        expect(await call(method, '/p', body)).toEqual(forbidden);
      }
    });

    it('sin tenant no se escribe, aunque fallen las barreras anteriores', () => {
      expect(tenantIdOf(ACTOR)).toBe('tenant-a');
      expect(() => tenantIdOf(PLATFORM)).toThrow(
        ERROR_CATALOG.FORBIDDEN.message,
      );
    });
  });

  describe('nombre único por tenant', () => {
    const duplicate = envelope('CONFLICT', [
      { field: 'name', issue: 'duplicate' },
    ]);

    it.each([
      ['igual', 'Área Técnica'],
      ['con otras mayúsculas', 'áREA tÉCNICA'],
      ['con espacios en los extremos', '  Área Técnica\t'],
      [
        'con los acentos en otra forma Unicode',
        'Área Técnica'.normalize('NFD'),
      ],
    ])('409 al crear o renombrar con un nombre %s', async (_label, name) => {
      store.roles = [role('r-1', { name: 'Área Técnica' }), role('r-2')];
      const before = [...store.roles];
      expect(await call('POST', '', { name })).toEqual(duplicate);
      expect(await call('PATCH', '/r-2', { name })).toEqual(duplicate);
      expect(store.roles).toEqual(before);
      // Es un dato repetido, no un intento denegado.
      expect(record).not.toHaveBeenCalled();
    });

    it('iguala letras que solo se componen en minúscula: «J» + U+030C y «ǰ»', async () => {
      const [upper, lower] = ['J\u030c', '\u01f0'];
      expect(roleNameKey(upper)).toBe(lower);
      for (const [used, name] of [
        [upper, lower],
        [lower, upper],
      ]) {
        store.roles = [role('r-1', { name: used })];
        expect(await call('POST', '', { name })).toEqual(duplicate);
      }
    });

    it('no choca con otro tenant, con otros acentos ni consigo mismo', async () => {
      store.roles = [
        role('r-b', { name: 'Área', tenantId: 'tenant-b' }),
        role('r-1', { name: 'Area' }),
      ];
      expect((await call('POST', '', { name: 'Área' })).status).toBe(201);
      expect(
        (await call('PATCH', '/r-1', { name: 'AREA' })).body,
      ).toMatchObject({ name: 'AREA' });
    });
  });

  describe('reglas de los roles', () => {
    it.each(WRITES_BY_ID)(
      '%s de un rol de sistema responde 422, antes que cualquier 409',
      async (method, body) => {
        store.roles = [
          role('sis', { type: 'system' }),
          role('r-1', { name: 'Otro nombre' }),
        ];
        store.assigned = [{ tenantId: 'tenant-a', roleId: 'sis' }];
        const before = [...store.roles];
        const immutable = envelope('RBAC_SYSTEM_ROLE_IMMUTABLE');
        expect(await call(method, '/sis', body)).toEqual(immutable);
        expect(record.mock.calls).toEqual(
          audited({
            action: ACTIONS[method as keyof typeof ACTIONS],
            resourceId: 'sis',
            outcome: 'denied',
            reason: 'system_role_immutable',
          }),
        );
        if (method === 'PATCH') {
          expect(await call(method, '/sis', {})).toEqual(immutable);
        }
        expect(store.roles).toEqual(before);
      },
    );

    it('409 al eliminar un rol con asignaciones', async () => {
      store.roles = [role('r-1')];
      store.assigned = [{ tenantId: 'tenant-a', roleId: 'r-1' }];
      const remove = jest.spyOn(store, 'delete');
      expect(await call('DELETE', '/r-1')).toEqual(
        envelope('RBAC_ROLE_IN_USE'),
      );
      expect(remove).not.toHaveBeenCalled();
      expect(record.mock.calls).toEqual(
        audited({
          action: 'role.delete',
          resourceId: 'r-1',
          outcome: 'denied',
          reason: 'role_in_use',
        }),
      );
    });

    it('no elimina si el puerto no responde un booleano', async () => {
      store.roles = [role('r-1')];
      jest
        .spyOn(store, 'hasAssignments')
        .mockResolvedValue(undefined as unknown as boolean);
      expect((await call('DELETE', '/r-1')).status).toBe(409);
      expect(store.roles).toHaveLength(1);
    });

    it('otra petición se adelanta entre la lectura y la escritura', async () => {
      store.roles = [role('r-1')];
      store.beforeWrite = () => {
        store.assigned = [{ tenantId: 'tenant-a', roleId: 'r-1' }];
      };
      expect(await call('DELETE', '/r-1')).toEqual(
        envelope('RBAC_ROLE_IN_USE'),
      );
      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'denied', reason: 'role_in_use' }),
      );

      store.beforeWrite = () => {
        store.roles = [];
      };
      store.assigned = [];
      record.mockClear();
      for (const [method, body] of WRITES_BY_ID) {
        store.roles = [role('r-1')];
        expect(await call(method, '/r-1', body)).toEqual(envelope('NOT_FOUND'));
      }
      expect(record).not.toHaveBeenCalled();
    });

    it.each([
      [
        'una clave que el actor no tiene',
        ['roles:read', 'audit:read'],
        envelope('RBAC_PRIVILEGE_ESCALATION'),
        'permission_not_held',
      ],
      [
        'una clave de plataforma',
        ['platform-roles:read'],
        envelope('RBAC_PRIVILEGE_ESCALATION'),
        'platform_permission_in_tenant_role',
      ],
      [
        'claves fuera del catálogo',
        ['x:read', 'audit:read', 'y:read', 'x:read'],
        envelope(
          'RBAC_UNKNOWN_PERMISSION',
          ['x:read', 'y:read'].map((key) => ({
            field: 'permissionKeys',
            issue: 'unknown_permission',
            key,
          })),
        ),
        'unknown_permission',
      ],
    ])('no crea un rol con %s', async (_label, keys, expected, reason) => {
      // Con un nombre ya usado: el 422 va antes que el 409.
      store.roles = [role('r-1', { name: 'Usado' })];
      expect(
        await call('POST', '', { name: 'Usado', permissionKeys: keys }),
      ).toEqual(expected);
      expect(store.roles).toHaveLength(1);
      expect(record.mock.calls).toEqual(
        audited({
          action: 'role.create',
          resourceId: null,
          outcome: 'denied',
          reason,
        }),
      );
    });

    it('PATCH no admite permissionKeys', async () => {
      store.roles = [role('r-1')];
      expect(
        await call('PATCH', '/r-1', { permissionKeys: ['roles:read'] }),
      ).toEqual(invalid(['permissionKeys', 'unknown_field']));
    });

    it('un actor restringido a empresas no crea, edita ni elimina', async () => {
      context = RESTRICTED;
      store.roles = [role('r-1')];
      const before = [...store.roles];
      const escalation = envelope('RBAC_PRIVILEGE_ESCALATION');
      expect(await call('POST', '', { name: 'Rol' })).toEqual(escalation);
      for (const [method, body] of WRITES_BY_ID) {
        expect(await call(method, '/r-1', body)).toEqual(escalation);
      }
      expect(store.roles).toEqual(before);
      expect(record.mock.calls).toEqual(
        [
          { action: 'role.create', resourceId: null },
          { action: 'role.update', resourceId: 'r-1' },
          { action: 'role.delete', resourceId: 'r-1' },
        ].flatMap((event) =>
          audited({
            ...event,
            outcome: 'denied',
            reason: 'company_restricted_actor',
          }),
        ),
      );
    });
  });

  describe('validación del cuerpo', () => {
    // 80 caracteres Unicode que ocupan 160 unidades UTF-16.
    const LONGEST = '😀'.repeat(80);
    const NAME_ISSUES: [string, unknown, string][] = [
      ['vacío', '', 'blank'],
      ['solo espacios', ' \t\n ', 'blank'],
      ['81 caracteres', `${LONGEST}x`, 'too_long'],
      ['null', null, 'invalid_type'],
      ['un número', 7, 'invalid_type'],
      ['un array', ['Rol'], 'invalid_type'],
    ];
    const BOTH: [string, object, ReturnType<typeof invalid>][] = [
      ...NAME_ISSUES.map(([label, name, issue]): (typeof BOTH)[number] => [
        `nombre: ${label}`,
        { name },
        invalid(['name', issue]),
      ]),
      [
        'descripción de 501 caracteres',
        { name: 'Rol', description: 'x'.repeat(501) },
        invalid(['description', 'too_long']),
      ],
      [
        'descripción que no es texto',
        { name: 'Rol', description: {} },
        invalid(['description', 'invalid_type']),
      ],
      [
        'campos desconocidos',
        { name: 'Rol', type: 'system', id: 'x' },
        invalid(['type', 'unknown_field'], ['id', 'unknown_field']),
      ],
      [
        'varios errores a la vez',
        { otro: 1, name: ' ', description: 5 },
        invalid(
          ['otro', 'unknown_field'],
          ['name', 'blank'],
          ['description', 'invalid_type'],
        ),
      ],
      ['un array', [], invalid(['body', 'invalid_type'])],
    ];

    it.each(BOTH)('POST y PATCH: %s', async (_label, body, expected) => {
      store.roles = [role('r-1')];
      expect(await call('POST', '', body)).toEqual(expected);
      expect(await call('PATCH', '/r-1', body)).toEqual(expected);
      expect(store.tenants).toEqual([]);
    });

    describe.each([
      ['NUL', '\u0000', false],
      ['U+0008', '\u0008', false],
      ['tabulador', '\t', true],
      ['salto de línea', '\n', true],
      ['U+000B', '\u000b', false],
      ['U+000C', '\u000c', false],
      ['retorno de carro', '\r', true],
      ['U+000E', '\u000e', false],
      ['U+001F', '\u001f', false],
      ['U+007F', '\u007f', false],
    ])('carácter de control %s', (_label, char, inDescription) => {
      it.each<[Method, string]>([
        ['POST', ''],
        ['PATCH', '/r-1'],
      ])(
        '%s: nunca en name; en description, según §11.4',
        async (method, path) => {
          store.roles = [role('r-1')];
          expect(await call(method, path, { name: `a${char}b` })).toEqual(
            invalid(['name', 'invalid']),
          );
          expect(store.tenants).toEqual([]);
          const description = `a${char}b${char}`;
          const res = await call(method, path, { description, name: 'Rol' });
          if (inDescription) expect(res.body).toMatchObject({ description });
          else expect(res).toEqual(invalid(['description', 'invalid']));
        },
      );
    });

    it.each<[Method, string, number]>([
      ['POST', '', 201],
      ['PATCH', '/r-1', 200],
    ])(
      '%s guarda tal cual una descripción de varias líneas',
      async (method, path, status) => {
        store.roles = [role('r-1')];
        const description = '\tTurnos:\r\n\t- noche\n\t- día\r\n';
        const body = { name: 'Rol', description };
        expect(await call(method, path, body)).toMatchObject({
          status,
          body: { description },
        });
        // Un carácter admitido no deja pasar otro que no lo está.
        expect(
          await call(method, path, {
            name: 'Rol',
            description: `${description}\u0000`,
          }),
        ).toEqual(invalid(['description', 'invalid']));
      },
    );

    it('los espacios se recortan antes de buscar caracteres de control', async () => {
      store.roles = [role('r-1')];
      const trimmed = { body: { name: 'Rol ~\u0080' } };
      const body = { name: '\t Rol ~\u0080\r\n', description: ' ~\u0080' };
      expect(await call('PATCH', '/r-1', body)).toMatchObject(trimmed);
      store.roles = [];
      expect(await call('POST', '', body)).toMatchObject(trimmed);
      // NUL no es un espacio: no se recorta.
      expect(await call('POST', '', { name: 'Rol\u0000' })).toEqual(
        invalid(['name', 'invalid']),
      );
    });

    it.each<[string, object, ReturnType<typeof invalid>]>([
      ['sin nombre', {}, invalid(['name', 'required'])],
      ...[null, 'roles:read', ['roles:read', 1], { 0: 'roles:read' }].map(
        (permissionKeys): [string, object, ReturnType<typeof invalid>] => [
          `permissionKeys ${JSON.stringify(permissionKeys)}`,
          { name: 'Rol', permissionKeys },
          invalid(['permissionKeys', 'invalid_type']),
        ],
      ),
    ])('POST: %s', async (_label, body, expected) => {
      expect(await call('POST', '', body)).toEqual(expected);
    });

    it('sin cuerpo, o con otro Content-Type, no equivale a {}', async () => {
      store.roles = [role('r-1')];
      const expected = invalid(['body', 'invalid_type']);
      expect(await call('PATCH', '/r-1', undefined, {})).toEqual(expected);
      expect(await call('POST', '', undefined, {})).toEqual(expected);
      expect(
        await call('PATCH', '/r-1', '{}', { 'content-type': 'text/plain' }),
      ).toEqual(expected);
    });

    it('acepta los máximos, contados en caracteres Unicode', async () => {
      const body = { name: ` ${LONGEST} `, description: '😀'.repeat(500) };
      expect(await call('POST', '', body)).toMatchObject({
        status: 201,
        body: { name: LONGEST, description: body.description },
      });
    });
  });

  describe('GET /roles', () => {
    interface Page {
      items: { id: string }[];
      page: { limit: number; nextCursor: string | null; hasMore: boolean };
    }
    const list = async (query = ''): Promise<Page> => {
      const res = await call('GET', query);
      expect(res).toMatchObject({ status: 200, cacheControl: 'no-store' });
      return res.body as Page;
    };
    /** Ids de todas las páginas, siguiendo el cursor. */
    const walk = async (query: string): Promise<string[][]> => {
      const pages: string[][] = [];
      let cursor = '';
      do {
        const { items, page } = await list(`?${query}${cursor}`);
        pages.push(items.map(({ id }) => id));
        expect(page.hasMore).toBe(page.nextCursor !== null);
        cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : '';
      } while (cursor && pages.length < 10);
      return pages;
    };
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));

    beforeEach(() => {
      store.roles = [
        role('r-3', { name: 'beta', createdAt: at(1) }),
        role('r-1', { name: 'Gamma', createdAt: at(2) }),
        role('r-2', { name: 'Alfa', createdAt: at(2), type: 'system' }),
        role('r-5', { name: 'épsilon', createdAt: at(2) }),
        role('r-4', { name: 'Delta', createdAt: at(3), type: 'system' }),
      ];
    });

    it('sin permissionKeys, 20 por página y por nombre', async () => {
      store.roles = [role('r-1', { description: 'Uno' })];
      expect(await list()).toEqual({
        items: [
          {
            id: 'r-1',
            name: 'Rol r-1',
            description: 'Uno',
            type: 'custom',
            scope: 'tenant',
            tenantId: 'tenant-a',
            permissionCount: 1,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        page: { limit: 20, nextCursor: null, hasMore: false },
      });
      store.roles = [];
      expect((await list('?limit=100')).page).toEqual({
        limit: 100,
        nextCursor: null,
        hasMore: false,
      });
    });

    it.each([
      ['limit=2', [['r-2', 'r-3'], ['r-4', 'r-1'], ['r-5']]],
      ['limit=2&sort=name', [['r-2', 'r-3'], ['r-4', 'r-1'], ['r-5']]],
      ['limit=2&sort=-name', [['r-5', 'r-1'], ['r-4', 'r-3'], ['r-2']]],
      // Tres roles con la misma fecha: el id evita saltos y repetidos.
      ['limit=2&sort=createdAt', [['r-3', 'r-1'], ['r-2', 'r-5'], ['r-4']]],
      ['limit=2&sort=-createdAt', [['r-4', 'r-5'], ['r-2', 'r-1'], ['r-3']]],
      ['limit=5', [['r-2', 'r-3', 'r-4', 'r-1', 'r-5']]],
      ['limit=1&type=system', [['r-2'], ['r-4']]],
      ['type=custom', [['r-3', 'r-1', 'r-5']]],
    ])('recorre %s sin saltos ni repetidos', async (query, pages) => {
      expect(await walk(query)).toEqual(pages);
    });

    const cursor = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    it.each([
      ['limit=0', 'limit', 'out_of_range'],
      ['limit=101', 'limit', 'out_of_range'],
      ['limit=-1', 'limit', 'out_of_range'],
      ['limit=1.5', 'limit', 'out_of_range'],
      ['limit=1e1', 'limit', 'out_of_range'],
      ['limit=', 'limit', 'out_of_range'],
      ['limit=2&limit=3', 'limit', 'out_of_range'],
      ['sort=id', 'sort', 'invalid'],
      ['sort=name&sort=name', 'sort', 'invalid'],
      ['type=otro', 'type', 'invalid'],
      ['type=', 'type', 'invalid'],
      ['cursor=', 'cursor', 'invalid'],
      ['cursor=%7B%7D', 'cursor', 'invalid'],
      ['cursor=a&cursor=b', 'cursor', 'invalid'],
      [`cursor=${cursor({ id: 'r-1' })}`, 'cursor', 'invalid'],
      [`cursor=${cursor(['name', 'alfa'])}`, 'cursor', 'invalid'],
      [`cursor=${cursor(['name', 1, 'r-1'])}`, 'cursor', 'invalid'],
      [`cursor=${cursor(['name', 'alfa', ''])}`, 'cursor', 'invalid'],
      ...['\u0000', '\u001f', '\u007f'].flatMap((char) => [
        [`cursor=${cursor(['name', `a${char}`, 'r-1'])}`, 'cursor', 'invalid'],
        [`cursor=${cursor(['name', 'alfa', `r${char}`])}`, 'cursor', 'invalid'],
      ]),
      // De una lista con otro orden.
      [`cursor=${cursor(['-name', 'alfa', 'r-1'])}`, 'cursor', 'invalid'],
      [
        `sort=createdAt&cursor=${cursor(['createdAt', 'ayer', 'r-1'])}`,
        'cursor',
        'invalid',
      ],
    ])('400 con %s', async (query, field, issue) => {
      expect(await call('GET', `?${query}`)).toEqual(invalid([field, issue]));
      expect(store.tenants).toEqual([]);
    });

    it('reúne los errores e ignora los parámetros desconocidos', async () => {
      expect(await call('GET', '?limit=x&sort=x&type=x&cursor=x')).toEqual(
        invalid(
          ['limit', 'out_of_range'],
          ['type', 'invalid'],
          ['sort', 'invalid'],
        ),
      );
      const ids = (page: Page) => page.items.map(({ id }) => id);
      expect(ids(await list('?tenantId=tenant-b'))).toEqual(ids(await list()));
      expect(new Set(store.tenants)).toEqual(new Set(['tenant-a']));
    });
  });
});

describe('/api/v1/roles en runtime, sin persistencia (ADR-009)', () => {
  let app: NestExpressApplication;
  let call: Awaited<ReturnType<typeof startApp>>['call'];

  beforeAll(async () => {
    // Solo se sustituye la sesión, que tampoco existe todavía (ADR-004).
    ({ app, call } = await startApp(() => ACTOR));
  });
  afterAll(() => app.close());

  it('los puertos registrados son los que responden 503', async () => {
    expect(app.get(RoleRepository)).toBeInstanceOf(UnavailableRoleStore);
    const usage = app.get(RoleUsageRepository);
    expect(usage).toBeInstanceOf(UnavailableRoleStore);
    await expect(usage.hasAssignments('tenant-a', 'r-1')).rejects.toMatchObject(
      { code: 'SERVICE_UNAVAILABLE' },
    );
    for (const write of [
      () => app.get(RoleRepository).update('tenant-a', 'r-1', {}),
      () => app.get(RoleRepository).delete('tenant-a', 'r-1'),
    ]) {
      await expect(write()).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
    }
  });

  it.each<[Method, string, body: unknown]>([
    ['GET', '', undefined],
    ['POST', '', { name: 'Rol' }],
    ['GET', '/r-1', undefined],
    ['PATCH', '/r-1', { name: 'Rol' }],
    ['DELETE', '/r-1', undefined],
  ])('%s /roles%s responde 503 con envelope', async (method, path, body) => {
    expect(await call(method, path, body)).toEqual(
      envelope('SERVICE_UNAVAILABLE'),
    );
  });

  it('un cambio guardado se registra en el log sin motivo ni nivel warn', async () => {
    const sink = app.get(AuditSink);
    expect(sink).toBeInstanceOf(LogAuditSink);
    const { logger } = sink as unknown as { logger: LoggerService };
    const log = jest.spyOn(logger, 'log').mockReturnValue(undefined);
    const warn = jest.spyOn(logger, 'warn' as never);
    const event = {
      action: 'role.create',
      resourceType: 'role',
      resourceId: 'r-1',
      tenantId: 'tenant-a',
      requestId: 'req-1',
      outcome: 'succeeded',
    } as const;
    await sink.record({
      ...event,
      actor: { type: 'user', id: 'usuario-a' },
    });
    expect(log.mock.calls).toEqual([
      [
        {
          msg: 'audit event',
          actorType: 'user',
          actorId: 'usuario-a',
          ...event,
        },
      ],
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('OpenAPI publica las rutas con sus parámetros y cuerpos', () => {
    const { paths } = buildOpenApiDocument(app);
    const statuses = (operation?: OperationObject) =>
      Object.keys(operation?.responses ?? {});
    const parameters = (operation?: OperationObject) =>
      operation?.parameters?.flatMap((p) => ('name' in p ? [p.name] : []));
    const [all, one] = [paths['/roles'], paths['/roles/{roleId}']];

    expect(parameters(all.get)?.sort()).toEqual([
      'cursor',
      'limit',
      'sort',
      'type',
    ]);
    expect(all.post?.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { required: ['name'], additionalProperties: false },
        },
      },
    });
    expect(parameters(one.get)).toEqual(['roleId']);
    expect(
      [all.get, all.post, one.get, one.patch, one.delete].map(statuses),
    ).toEqual(['200', '201', '200', '200', '204'].map((ok) => [ok, 'default']));
  });
});
