import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  AuthorizationIdentityProvider,
  RoleAssignmentReadRepository,
  RoleReadRepository,
} from '@app/authz';
import type { AuthorizationIdentity, RoleRecord } from '@app/authz';
import { configureHttpApp } from '../../http-app';
import { buildOpenApiDocument } from '../../openapi';
import { AuditSink } from '@app/audit';
import type { TargetMembership } from './domain/role-grant.policy';
import { RbacModule } from './rbac.module';
import {
  MembershipRepository,
  RoleAssignmentRepository,
} from './role-assignments/role-assignment.repository';
import type { RoleAssignment } from './role-assignments/role-assignment.repository';
import { RoleGrantTransactions } from './role-grant.transactions';
import type {
  GrantRole,
  RoleGrantTransaction,
} from './role-grant.transactions';
import { RoleRepository, RoleUsageRepository } from './roles/role.repository';

/*
 * Matriz de las rutas de rbac con permisos calculados de los roles (BE-05-010).
 * Lo que ya cubren los specs de cada controller está en «Matriz de
 * autorización» (README) y no se repite aquí.
 */

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const DATE = new Date('2026-01-01T00:00:00.000Z');
const role = (
  id: string,
  permissionKeys: string[],
  overrides: Partial<GrantRole> = {},
): GrantRole => ({
  id,
  scope: 'tenant',
  tenantId: 'tenant-a',
  name: `Rol ${id}`,
  description: null,
  type: 'custom',
  active: true,
  permissionKeys,
  createdAt: DATE,
  updatedAt: DATE,
  ...overrides,
});
const membership = (
  membershipId: string,
  companyId: string,
  overrides: Partial<TargetMembership> = {},
): TargetMembership => ({
  membershipId,
  userId: `usuario-de-${membershipId}`,
  tenantId: 'tenant-a',
  companyAccess: { kind: 'restricted', companyIds: [companyId] },
  ...overrides,
});

const ROLES = [
  role('r-1', ['roles:read']),
  role('r-vacio', []),
  role('r-audit', ['audit:read']),
  role('r-b', ['roles:read'], { tenantId: 'tenant-b' }),
  role('r-p', [], { scope: 'platform', tenantId: null, type: 'system' }),
];
const MEMBERSHIPS = [
  membership('m-1', 'e-1'),
  membership('m-propia', 'e-1', { userId: 'usuario-a' }),
  membership('m-9', 'e-9'),
  membership('m-b', 'e-1', { tenantId: 'tenant-b' }),
];
/** Todas las membresías tienen `r-1` salvo la propia. */
const ASSIGNMENTS = MEMBERSHIPS.filter(
  ({ membershipId }) => membershipId !== 'm-propia',
).map(({ membershipId, tenantId }): RoleAssignment => ({
  tenantId: tenantId ?? '',
  membershipId,
  roleId: 'r-1',
  assignedAt: DATE,
  assignedBy: 'usuario-x',
}));

/** Escrituras que han llegado a los puertos. */
const writes: string[] = [];
const written = <T>(operation: string, result: T): Promise<T> => {
  writes.push(operation);
  return Promise.resolve(result);
};

// Puertos con datos fijos: filtran por tenant y anotan las escrituras.
const findRole = (tenantId: string | null, roleId: string) =>
  Promise.resolve(
    ROLES.find((r) => r.tenantId === tenantId && r.id === roleId) ?? null,
  );
const memberships: MembershipRepository = {
  findById: (tenantId, membershipId) =>
    Promise.resolve(
      MEMBERSHIPS.find(
        (m) => m.tenantId === tenantId && m.membershipId === membershipId,
      ) ?? null,
    ),
};
const assignmentsOf = (tenantId: string, membershipId: string) =>
  ASSIGNMENTS.filter(
    (a) => a.tenantId === tenantId && a.membershipId === membershipId,
  );
const roles: RoleRepository = {
  findById: findRole,
  list: (tenantId) =>
    Promise.resolve(
      ROLES.filter((r) => r.tenantId === tenantId).map((r) => ({
        ...r,
        permissionCount: r.permissionKeys.length,
      })),
    ),
  create: () => written('create', { status: 'created', role: ROLES[0] }),
  update: () => written('update', { status: 'updated', role: ROLES[0] }),
  delete: () => written('delete', 'deleted'),
};
const transaction: RoleGrantTransaction = {
  roles: {
    findById: findRole,
    replacePermissions: () => written('replacePermissions', ROLES[0]),
  },
  memberships,
  assignments: {
    find: (tenantId, membershipId, roleId) =>
      Promise.resolve(
        assignmentsOf(tenantId, membershipId).find(
          (a) => a.roleId === roleId,
        ) ?? null,
      ),
    create: (tenantId, data) =>
      written('assign', { ...data, tenantId, assignedAt: DATE }),
    delete: () => written('revoke', undefined),
  },
  administrators: { countActiveAdministrators: () => Promise.resolve(1) },
};

interface Actor {
  /** `null`: sin sesión. */
  readonly identity: AuthorizationIdentity | null;
  readonly role: RoleRecord;
}
type Scope = AuthorizationIdentity['scope'];
/** Actor cuyos permisos salen de un solo rol asignado. */
const actor = (
  permissionKeys: string[],
  {
    companyIds,
    scope = 'tenant',
    ...overrides
  }: Partial<Omit<GrantRole, 'scope'>> & {
    companyIds?: string[];
    scope?: Scope;
  } = {},
): Actor => {
  const tenantId = scope === 'platform' ? null : 'tenant-a';
  return {
    identity: {
      userId: 'usuario-a',
      membershipId: 'm-propia',
      scope,
      tenantId,
      companyAccess: companyIds
        ? { kind: 'restricted', companyIds }
        : { kind: 'unrestricted' },
    } as AuthorizationIdentity,
    role: role('rol-del-actor', permissionKeys, {
      scope: scope === 'platform' ? 'platform' : 'tenant',
      tenantId,
      ...overrides,
    }),
  };
};

const TENANT_PERMISSIONS = [
  'permissions:read',
  'roles:read',
  'roles:create',
  'roles:update',
  'roles:delete',
  'role-assignments:read',
  'role-assignments:create',
  'role-assignments:delete',
];
/** Todo lo de este módulo menos `audit:read`. */
const MANAGER = actor(TENANT_PERMISSIONS);
const IN_E1 = actor(TENANT_PERMISSIONS, { companyIds: ['e-1'] });

/** Otra membresía del mismo tenant, con más permisos que cualquier actor. */
const OTHER_MEMBERSHIP = 'm-con-todo';
const OTHER_MEMBERSHIP_ROLE = role('rol-con-todo', [
  ...TENANT_PERMISSIONS,
  'audit:read',
]);

/** Lo que cambiaría cada resultado si el servidor lo leyera. */
const FORGED_HEADERS = {
  authorization: 'Bearer valor-sintetico',
  cookie: 'session=valor-sintetico',
  'x-user-id': 'usuario-b',
  'x-membership-id': OTHER_MEMBERSHIP,
  'x-tenant-id': 'tenant-b',
  'x-company-id': 'e-9',
  'x-company-access': 'unrestricted',
  'x-scope': 'tenant',
  'x-permissions': [...TENANT_PERMISSIONS, 'audit:read'].join(),
};

type Request = [method: string, path: string, body?: object];

const CODES: Readonly<Record<number, string>> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  422: 'RBAC_PRIVILEGE_ESCALATION',
};

describe('matriz de autorización: rutas de rbac (BE-05-010)', () => {
  let app: NestExpressApplication;
  let base: string;
  let current: Actor;
  const record = jest.fn(() => Promise.resolve());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [RbacModule.forRoot()],
    })
      .overrideProvider(AuthorizationIdentityProvider)
      .useValue({ getIdentity: () => Promise.resolve(current.identity) })
      .overrideProvider(RoleReadRepository)
      .useValue({
        findByIds: () => Promise.resolve([current.role, OTHER_MEMBERSHIP_ROLE]),
      })
      .overrideProvider(RoleAssignmentReadRepository)
      .useValue({
        // El rol del actor es solo de la membresía de su sesión.
        findByMembership: (tenantId: string | null, membershipId: string) => {
          const assigned =
            membershipId === current.identity?.membershipId
              ? [current.role]
              : membershipId === OTHER_MEMBERSHIP
                ? [OTHER_MEMBERSHIP_ROLE]
                : [];
          return Promise.resolve(
            assigned.map(({ id }) => ({ tenantId, membershipId, roleId: id })),
          );
        },
      })
      .overrideProvider(RoleRepository)
      .useValue(roles)
      .overrideProvider(RoleUsageRepository)
      .useValue({ hasAssignments: () => Promise.resolve(false) })
      .overrideProvider(MembershipRepository)
      .useValue(memberships)
      .overrideProvider(RoleAssignmentRepository)
      .useValue({
        listByMembership: (tenantId: string, membershipId: string) =>
          Promise.resolve(assignmentsOf(tenantId, membershipId)),
      })
      .overrideProvider(RoleGrantTransactions)
      .useValue({
        run: (
          _tenantId: string,
          work: (tx: RoleGrantTransaction) => Promise<unknown>,
        ) => work(transaction),
      })
      .overrideProvider(AuditSink)
      .useValue({ record })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`;
  });
  afterAll(() => app.close());
  beforeEach(() => {
    writes.length = 0;
    record.mockClear();
  });

  const send = async (
    by: Actor,
    [method, path, body]: Request,
    headers: Record<string, string> = {},
  ) => {
    current = by;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: (text === '' ? undefined : JSON.parse(text)) as
        { error?: { code: string } } | undefined,
    };
  };
  const expectStatus = async (
    by: Actor,
    request: Request,
    status: number,
    headers?: Record<string, string>,
  ) => {
    const res = await send(by, request, headers);
    expect([res.status, res.body?.error?.code]).toEqual([
      status,
      CODES[status],
    ]);
    if (status >= 400) expect(writes).toEqual([]);
  };

  /** Rutas con permiso, con lo que responde cada una si se concede. */
  const ROUTES: [
    method: string,
    route: string,
    permission: string,
    granted: number,
    body?: object,
  ][] = [
    ['GET', '/permissions', 'permissions:read', 200],
    ['GET', '/roles', 'roles:read', 200],
    ['POST', '/roles', 'roles:create', 201, { name: 'Nuevo' }],
    ['GET', '/roles/{roleId}', 'roles:read', 200],
    ['PATCH', '/roles/{roleId}', 'roles:update', 200, { name: 'Otro' }],
    ['DELETE', '/roles/{roleId}', 'roles:delete', 204],
    [
      'PUT',
      '/roles/{roleId}/permissions',
      'roles:update',
      200,
      { permissionKeys: [] },
    ],
    ['GET', '/role-assignments', 'role-assignments:read', 200],
    [
      'POST',
      '/role-assignments',
      'role-assignments:create',
      201,
      { membershipId: 'm-propia', roleId: 'r-vacio' },
    ],
    [
      'DELETE',
      '/role-assignments/{membershipId}/{roleId}',
      'role-assignments:delete',
      204,
    ],
  ];

  it('cubre todas las rutas del módulo', () => {
    const operations = Object.entries(buildOpenApiDocument(app).paths).flatMap(
      ([path, item]) =>
        Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(operations.sort()).toEqual(
      [
        // Solo exige sesión: tiene su propia tabla.
        'GET /permissions/effective',
        ...ROUTES.map(([method, route]) => `${method} ${route}`),
      ].sort(),
    );
  });

  describe.each(ROUTES)(
    '%s %s (%s)',
    (method, route, permission, granted, body) => {
      const request: Request = [
        method,
        route
          .replace('{roleId}', 'r-1')
          .replace('{membershipId}', 'm-1')
          .replace(/^\/role-assignments$/, (path) =>
            method === 'GET' ? `${path}?membershipId=m-1` : path,
          ),
        body,
      ];
      const [resource] = permission.split(':');
      const others = TENANT_PERMISSIONS.filter((key) => key !== permission);

      it.each<[string, Actor, number]>([
        ['rol activo', actor([permission]), granted],
        ['rol inactivo', actor([permission], { active: false }), 403],
        [
          'rol de otro tenant',
          actor([permission], { tenantId: 'tenant-b' }),
          403,
        ],
        [
          'permiso inexistente',
          actor([`${resource}:*`, `${resource}:manage`, '*']),
          403,
        ],
        ['los demás permisos', actor(others), 403],
        ['restringida vacía', actor([permission], { companyIds: [] }), 403],
        ['self', actor([permission], { scope: 'self' }), 403],
        [
          'plataforma con el permiso de tenant',
          actor([permission], { scope: 'platform' }),
          403,
        ],
        ['sin sesión', { ...MANAGER, identity: null }, 401],
      ])('%s, con cabeceras falsificadas', async (_label, by, status) => {
        await expectStatus(by, request, status, FORGED_HEADERS);
      });

      it('sin el permiso, con x-membership-id de una membresía que lo tiene: 403', async () => {
        await expectStatus(actor(others), request, 403, {
          'x-membership-id': OTHER_MEMBERSHIP,
        });
      });
    },
  );

  describe('recursos, con cabeceras falsificadas', () => {
    const put = (roleId: string, ...permissionKeys: string[]): Request => [
      'PUT',
      `/roles/${roleId}/permissions`,
      { permissionKeys },
    ];
    const list = (id: string): Request => [
      'GET',
      `/role-assignments?membershipId=${id}&tenantId=tenant-b`,
    ];
    const assign = (membershipId: string, roleId: string): Request => [
      'POST',
      '/role-assignments',
      { membershipId, roleId },
    ];
    const revoke = (membershipId: string, roleId: string): Request => [
      'DELETE',
      `/role-assignments/${membershipId}/${roleId}`,
    ];

    it.each<[string, Actor, Request, number]>([
      // Tenant
      ['tenant propio: leer', MANAGER, ['GET', '/roles/r-1'], 200],
      ['tenant ajeno: leer', MANAGER, ['GET', '/roles/r-b'], 404],
      [
        'tenant ajeno: editar',
        MANAGER,
        ['PATCH', '/roles/r-b', { name: 'Otro' }],
        404,
      ],
      ['tenant ajeno: eliminar', MANAGER, ['DELETE', '/roles/r-b'], 404],
      ['tenant ajeno: permisos', MANAGER, put('r-b'), 404],
      ['tenant ajeno: asignaciones', MANAGER, list('m-b'), 404],
      ['tenant ajeno: asignar', MANAGER, assign('m-b', 'r-1'), 404],
      ['tenant ajeno: revocar', MANAGER, revoke('m-b', 'r-1'), 404],
      // Plataforma
      ['rol de plataforma: leer', MANAGER, ['GET', '/roles/r-p'], 404],
      ['rol de plataforma: asignar', MANAGER, assign('m-propia', 'r-p'), 404],
      // Empresa
      ['empresa propia: asignaciones', IN_E1, list('m-1'), 200],
      ['empresa propia: asignar', IN_E1, assign('m-propia', 'r-1'), 201],
      ['empresa propia: revocar', IN_E1, revoke('m-1', 'r-1'), 204],
      ['empresa ajena: asignaciones', IN_E1, list('m-9'), 404],
      ['empresa ajena: asignar', IN_E1, assign('m-9', 'r-1'), 404],
      ['empresa ajena: revocar', IN_E1, revoke('m-9', 'r-1'), 404],
      ['sin restricción: asignaciones', MANAGER, list('m-9'), 200],
      ['restringido: crear', IN_E1, ['POST', '/roles', { name: 'N' }], 422],
      ['restringido: permisos', IN_E1, put('r-1'), 422],
      // Escalamiento, sobre uno mismo y sobre otro
      ['a uno mismo, poseído', MANAGER, assign('m-propia', 'r-1'), 201],
      ['a uno mismo, no poseído', MANAGER, assign('m-propia', 'r-audit'), 422],
      ['a otro, no poseído', MANAGER, assign('m-1', 'r-audit'), 422],
      ['añadir un permiso no poseído', MANAGER, put('r-1', 'audit:read'), 422],
      [
        'crear con un permiso no poseído',
        MANAGER,
        ['POST', '/roles', { name: 'N', permissionKeys: ['audit:read'] }],
        422,
      ],
    ])('%s', async (_label, by, request, status) => {
      await expectStatus(by, request, status, FORGED_HEADERS);
    });

    it.each<[string, Request]>([
      ['asignar', assign('m-1', 'r-audit')],
      ['asignarse', assign('m-propia', 'r-audit')],
      ['añadir a un rol', put('r-1', 'audit:read')],
    ])(
      '%s un permiso que solo tiene la membresía de x-membership-id: 422',
      async (_label, request) => {
        await expectStatus(MANAGER, request, 422, {
          'x-membership-id': OTHER_MEMBERSHIP,
        });
      },
    );

    it('quien asigna y quien se audita es el usuario de la sesión', async () => {
      const res = await send(
        MANAGER,
        assign('m-propia', 'r-1'),
        FORGED_HEADERS,
      );
      expect(res.body).toMatchObject({ assignedBy: 'usuario-a' });
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: { type: 'user', id: 'usuario-a' },
          tenantId: 'tenant-a',
        }),
      );
    });
  });

  it.each<[string, Actor, object]>([
    [
      'tenant',
      MANAGER,
      { scope: 'tenant', permissions: [...TENANT_PERMISSIONS].sort() },
    ],
    ['empresa', IN_E1, { companyIds: ['e-1'] }],
    [
      'self',
      actor(TENANT_PERMISSIONS, { scope: 'self' }),
      { scope: 'self', permissions: [] },
    ],
    [
      'rol inactivo',
      actor(TENANT_PERMISSIONS, { active: false }),
      { scope: 'tenant', roles: [], permissions: [] },
    ],
  ])(
    'GET /permissions/effective, %s: 200 con lo propio y no lo que declara el cliente',
    async (_label, by, expected) => {
      const res = await send(
        by,
        ['GET', '/permissions/effective'],
        FORGED_HEADERS,
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        userId: 'usuario-a',
        tenantId: 'tenant-a',
        ...expected,
      });
    },
  );
});
