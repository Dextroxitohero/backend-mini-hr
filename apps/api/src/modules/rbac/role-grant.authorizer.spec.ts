import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AuthorizationContext } from '@app/authz';
import {
  AppException,
  JsonLogger,
  RequestContext,
  normalizeException,
} from '@app/common';
import { AuditSink, LogAuditSink } from '@app/audit';
import type { NewAuditEvent } from '@app/audit';
import { RBAC_ERRORS, rbacException } from './domain/rbac-errors';
import type { RbacErrorCode } from './domain/rbac-errors';
import { RbacModule } from './rbac.module';
import { RoleGrantAuthorizer } from './role-grant.authorizer';

const ACTOR: AuthorizationContext = {
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [{ id: 'rol-actor', name: 'Nombre privado', type: 'custom' }],
  permissions: ['roles:read'],
};
const ROLE = {
  id: 'rol-x',
  scope: 'tenant',
  tenantId: 'tenant-a',
  type: 'custom',
  permissionKeys: ['audit:read'],
} as const;
const SYSTEM_ROLE = { ...ROLE, type: 'system' } as const;
const PLATFORM_ROLE = { ...ROLE, scope: 'platform', tenantId: null } as const;
const MEMBERSHIP = {
  membershipId: 'membresia-b',
  userId: 'usuario-b',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
} as const;
const RESTRICTED_ACTOR: AuthorizationContext = {
  ...ACTOR,
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
};

type AttemptCase = [
  string,
  (grants: RoleGrantAuthorizer) => void,
  { status: number; code: string },
  Partial<NewAuditEvent>,
];

/** Con el `AuditSink` indicado o, sin él, con el de runtime. */
async function authorizer(record?: AuditSink['record']) {
  const builder = Test.createTestingModule({ imports: [RbacModule.forRoot()] });
  if (record) builder.overrideProvider(AuditSink).useValue({ record });
  const module = await builder.compile();
  return module.get(RoleGrantAuthorizer);
}

function errorOf(run: () => void): AppException {
  try {
    run();
  } catch (error) {
    if (error instanceof AppException) return error;
    throw error;
  }
  throw new Error('No se denegó');
}

describe('RoleGrantAuthorizer (BE-05-007)', () => {
  let logged: jest.SpyInstance;

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each<AttemptCase>([
    [
      'crear un rol con una clave no poseída',
      (grants) => grants.assertCanCreateRole(ACTOR, ROLE),
      { status: 422, code: 'RBAC_PRIVILEGE_ESCALATION' },
      {
        action: 'role.create',
        resourceType: 'role',
        resourceId: null,
        reason: 'permission_not_held',
      },
    ],
    [
      'añadir una clave no poseída',
      (grants) =>
        grants.assertCanChangePermissions(
          ACTOR,
          { ...ROLE, permissionKeys: [] },
          ['audit:read'],
        ),
      { status: 422, code: 'RBAC_PRIVILEGE_ESCALATION' },
      {
        action: 'role.permissions.update',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'permission_not_held',
        changes: [{ field: 'permissions', change: 'added' }],
      },
    ],
    [
      'editar un rol de plataforma',
      (grants) =>
        grants.assertCanMutateRole(ACTOR, PLATFORM_ROLE, 'role.update'),
      { status: 404, code: 'NOT_FOUND' },
      {
        action: 'role.update',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'out_of_scope',
      },
    ],
    [
      'eliminar un rol de otro tenant',
      (grants) =>
        grants.assertCanMutateRole(
          ACTOR,
          { ...ROLE, tenantId: 'tenant-b' },
          'role.delete',
        ),
      { status: 404, code: 'NOT_FOUND' },
      {
        action: 'role.delete',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'out_of_scope',
      },
    ],
    ...(['role.update', 'role.delete'] as const).map((action): AttemptCase => [
      `${action} sobre un rol de sistema`,
      (grants) => grants.assertCanMutateRole(ACTOR, SYSTEM_ROLE, action),
      { status: 422, code: 'RBAC_SYSTEM_ROLE_IMMUTABLE' },
      {
        action,
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'system_role_immutable',
      },
    ]),
    [
      'cambiar los permisos de un rol de sistema',
      (grants) => grants.assertCanChangePermissions(ACTOR, SYSTEM_ROLE, []),
      { status: 422, code: 'RBAC_SYSTEM_ROLE_IMMUTABLE' },
      {
        action: 'role.permissions.update',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'system_role_immutable',
        changes: [{ field: 'permissions', change: 'removed' }],
      },
    ],
    // Sin `changes`: dirían algo de los permisos de un rol ajeno.
    [
      'cambiar los permisos de un rol de otro tenant',
      (grants) =>
        grants.assertCanChangePermissions(
          ACTOR,
          { ...ROLE, tenantId: 'tenant-b' },
          [],
        ),
      { status: 404, code: 'NOT_FOUND' },
      {
        action: 'role.permissions.update',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'out_of_scope',
      },
    ],
    [
      'cambiar los permisos de un rol con datos fuera de tipo',
      (grants) =>
        grants.assertCanChangePermissions(
          ACTOR,
          { ...ROLE, permissionKeys: undefined as never },
          [],
        ),
      { status: 403, code: 'FORBIDDEN' },
      {
        action: 'role.permissions.update',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'invalid_input',
      },
    ],
    [
      'eliminar un rol de sistema de otro tenant',
      (grants) =>
        grants.assertCanMutateRole(
          ACTOR,
          { ...SYSTEM_ROLE, tenantId: 'tenant-b' },
          'role.delete',
        ),
      { status: 404, code: 'NOT_FOUND' },
      {
        action: 'role.delete',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'out_of_scope',
      },
    ],
    [
      'asignar un rol de plataforma a una membresía de tenant',
      (grants) => grants.assertCanAssignRole(ACTOR, PLATFORM_ROLE, MEMBERSHIP),
      { status: 404, code: 'NOT_FOUND' },
      {
        action: 'role-assignment.create',
        resourceType: 'role-assignment',
        resourceId: 'membresia-b/rol-x',
        reason: 'out_of_scope',
      },
    ],
    [
      'crear un rol, con un actor restringido a empresas',
      (grants) =>
        grants.assertCanCreateRole(RESTRICTED_ACTOR, {
          scope: 'tenant',
          permissionKeys: ['roles:read'],
        }),
      { status: 422, code: 'RBAC_PRIVILEGE_ESCALATION' },
      {
        action: 'role.create',
        resourceType: 'role',
        resourceId: null,
        reason: 'company_restricted_actor',
      },
    ],
    [
      'editar un rol, con un actor restringido a empresas',
      (grants) =>
        grants.assertCanMutateRole(RESTRICTED_ACTOR, ROLE, 'role.update'),
      { status: 422, code: 'RBAC_PRIVILEGE_ESCALATION' },
      {
        action: 'role.update',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'company_restricted_actor',
      },
    ],
    [
      'eliminar un rol, con un actor restringido a empresas',
      (grants) =>
        grants.assertCanMutateRole(RESTRICTED_ACTOR, ROLE, 'role.delete'),
      { status: 422, code: 'RBAC_PRIVILEGE_ESCALATION' },
      {
        action: 'role.delete',
        resourceType: 'role',
        resourceId: 'rol-x',
        reason: 'company_restricted_actor',
      },
    ],
    [
      'asignar un rol fuera de las empresas del actor',
      (grants) =>
        grants.assertCanAssignRole(
          RESTRICTED_ACTOR,
          { ...ROLE, permissionKeys: ['roles:read'] },
          MEMBERSHIP,
        ),
      { status: 404, code: 'NOT_FOUND' },
      {
        action: 'role-assignment.create',
        resourceType: 'role-assignment',
        resourceId: 'membresia-b/rol-x',
        reason: 'company_not_held',
      },
    ],
    [
      'revocar un rol fuera de las empresas del actor',
      (grants) =>
        grants.assertCanRevokeRole(RESTRICTED_ACTOR, ROLE, MEMBERSHIP),
      { status: 404, code: 'NOT_FOUND' },
      {
        action: 'role-assignment.delete',
        resourceType: 'role-assignment',
        resourceId: 'membresia-b/rol-x',
        reason: 'company_not_held',
      },
    ],
  ])(
    '%s: lanza el error y audita solo los campos del evento',
    async (_label, attempt, expected, event) => {
      const record = jest.fn().mockResolvedValue(undefined);
      const grants = await authorizer(record);
      const error = RequestContext.run({ requestId: 'req-1' }, () =>
        errorOf(() => attempt(grants)),
      );

      expect({ status: error.getStatus(), code: error.code }).toEqual(expected);
      expect(error.details).toBeUndefined();
      // Igualdad exacta: ni claves de permiso, ni nombres, ni otros datos.
      expect(record.mock.calls).toEqual([
        [
          {
            ...event,
            actor: { type: 'user', id: 'usuario-a' },
            tenantId: 'tenant-a',
            requestId: 'req-1',
            outcome: 'denied',
          },
        ],
      ]);
    },
  );

  it.each<[string, unknown]>([
    ['sin restricción', { kind: 'unrestricted' }],
    ['restringida sin empresas', { kind: 'restricted', companyIds: [] }],
    [
      'con una empresa ajena',
      { kind: 'restricted', companyIds: ['e-1', 'e-9'] },
    ],
    ['con companyAccess inválido', undefined],
  ])(
    'fuera de las empresas del actor, una membresía %s responde como si no existiera',
    async (_label, companyAccess) => {
      const record = jest.fn().mockResolvedValue(undefined);
      const grants = await authorizer(record);
      const outside = { ...MEMBERSHIP, companyAccess: companyAccess as never };
      const memberships = [
        outside,
        { ...outside, userId: ACTOR.userId },
        { ...MEMBERSHIP, tenantId: 'tenant-b' },
        { ...MEMBERSHIP, tenantId: null },
      ];
      // Tampoco cambia la respuesta el rol: con un permiso que el actor no
      // tiene, de plataforma o con datos corruptos.
      const roles = [
        ROLE,
        PLATFORM_ROLE,
        { ...ROLE, permissionKeys: undefined as never },
      ];
      // Lo que lanza un caso de uso si el repositorio no encuentra la membresía.
      const missing = normalizeException(new AppException('NOT_FOUND'));
      expect(missing).toMatchObject({ status: 404, code: 'NOT_FOUND' });

      for (const membership of memberships) {
        for (const role of roles) {
          const attempts = [
            () =>
              grants.assertCanAssignRole(RESTRICTED_ACTOR, role, membership),
            () =>
              grants.assertCanRevokeRole(RESTRICTED_ACTOR, role, membership),
          ];
          const responses = attempts.map((attempt) =>
            normalizeException(errorOf(attempt)),
          );
          expect(responses).toStrictEqual([missing, missing]);
        }
      }
      const audited = record.mock.calls as [NewAuditEvent][];
      const perMembership = roles.length * 2;
      expect(audited.map(([{ reason }]) => reason)).toEqual([
        ...Array<string>(2 * perMembership).fill('company_not_held'),
        ...Array<string>(2 * perMembership).fill('out_of_scope'),
      ]);
    },
  );

  it('desde plataforma: 403 al editar un rol suyo y 422 por ámbito', async () => {
    const grants = await authorizer(jest.fn().mockResolvedValue(undefined));
    const platform: AuthorizationContext = {
      ...ACTOR,
      scope: 'platform',
      tenantId: null,
      companyAccess: { kind: 'unrestricted' },
    };
    const own = { ...MEMBERSHIP, tenantId: null };
    expect(
      errorOf(() =>
        grants.assertCanMutateRole(platform, PLATFORM_ROLE, 'role.update'),
      ).code,
    ).toBe('FORBIDDEN');
    expect(
      errorOf(() => grants.assertCanAssignRole(platform, ROLE, own)).code,
    ).toBe('RBAC_SCOPE_MISMATCH');
  });

  describe('permisos fuera de tipo en un rol que otra regla ya deniega (BE-12-002 L-1)', () => {
    const MALFORMED: [string, unknown][] = [
      ['undefined', undefined],
      ['null', null],
      ['un texto', 'audit:read'],
      ['un objeto', { 0: 'audit:read', length: 1 }],
      ['una lista con algo que no es texto', ['audit:read', 7]],
    ];
    const DENIED = [
      [
        ACTOR,
        SYSTEM_ROLE,
        'RBAC_SYSTEM_ROLE_IMMUTABLE',
        'system_role_immutable',
      ],
      [
        RESTRICTED_ACTOR,
        ROLE,
        'RBAC_PRIVILEGE_ESCALATION',
        'company_restricted_actor',
      ],
    ] as const;

    it.each(MALFORMED)(
      '%s: 422 y un evento sin `changes`',
      async (_label, value) => {
        const record = jest.fn().mockResolvedValue(undefined);
        const grants = await authorizer(record);
        for (const [actor, role, code, reason] of DENIED) {
          // Mal formados los guardados y, después, los nuevos.
          for (const [current, next] of [
            [value, ['audit:read']],
            [['audit:read'], value],
          ]) {
            record.mockClear();
            const error = errorOf(() =>
              grants.assertCanChangePermissions(
                actor,
                { ...role, permissionKeys: current as never },
                next as never,
              ),
            );
            expect([error.getStatus(), error.code]).toEqual([422, code]);
            expect(record.mock.calls).toEqual([
              [
                {
                  actor: { type: 'user', id: 'usuario-a' },
                  action: 'role.permissions.update',
                  resourceType: 'role',
                  resourceId: 'rol-x',
                  tenantId: 'tenant-a',
                  requestId: null,
                  outcome: 'denied',
                  reason,
                },
              ],
            ]);
          }
        }
      },
    );
  });

  it('lista las claves desconocidas en details, no en la auditoría', async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const grants = await authorizer(record);
    const error = errorOf(() =>
      grants.assertCanChangePermissions(ACTOR, ROLE, ['x:read', 'y:read']),
    );
    expect(error.getStatus()).toBe(422);
    expect(error.code).toBe('RBAC_UNKNOWN_PERMISSION');
    expect(error.details).toEqual([
      { field: 'permissionKeys', issue: 'unknown_permission', key: 'x:read' },
      { field: 'permissionKeys', issue: 'unknown_permission', key: 'y:read' },
    ]);
    expect(JSON.stringify(record.mock.calls)).not.toMatch(/[xy]:read/);
  });

  it('lo permitido no lanza ni registra una denegación', async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const grants = await authorizer(record);
    const own = { ...ROLE, permissionKeys: ['roles:read'] };
    grants.assertCanCreateRole(ACTOR, own);
    grants.assertCanMutateRole(ACTOR, ROLE, 'role.update');
    grants.assertCanMutateRole(ACTOR, ROLE, 'role.delete');
    grants.assertCanChangePermissions(ACTOR, ROLE, ['audit:read']);
    grants.assertCanAssignRole(ACTOR, own, MEMBERSHIP);
    grants.assertCanRevokeRole(ACTOR, ROLE, MEMBERSHIP);
    expect(record).not.toHaveBeenCalled();
  });

  it('con un contexto inválido deniega y no registra el evento', async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const grants = await authorizer(record);
    const warned = jest
      .spyOn(Logger.prototype, 'warn')
      .mockReturnValue(undefined);
    const invalid = { ...ACTOR, tenantId: '' };
    expect(errorOf(() => grants.assertCanCreateRole(invalid, ROLE)).code).toBe(
      'FORBIDDEN',
    );
    expect(record).not.toHaveBeenCalled();
    expect(warned).toHaveBeenCalledTimes(1);
  });

  describe('si el AuditSink falla, la denegación se mantiene', () => {
    it.each<[string, () => Promise<void>, boolean]>([
      ['rechaza', () => Promise.reject(new TypeError('dato privado')), true],
      [
        'lanza',
        () => {
          throw new TypeError('dato privado');
        },
        true,
      ],
      ['no responde nunca', () => new Promise(() => {}), false],
    ])('%s', async (_label, record, failed) => {
      const grants = await authorizer(record);
      const error = errorOf(() => grants.assertCanCreateRole(ACTOR, ROLE));
      expect(error.code).toBe('RBAC_PRIVILEGE_ESCALATION');

      await new Promise(setImmediate);
      expect(logged.mock.calls).toEqual(
        failed
          ? [
              [
                {
                  msg: 'audit sink failed',
                  action: 'role.create',
                  reason: 'permission_not_held',
                  errorName: 'TypeError',
                },
              ],
            ]
          : [],
      );
    });

    it('tampoco la cambia que falle el log', async () => {
      logged.mockImplementation(() => {
        throw new Error('log caído');
      });
      const grants = await authorizer(() => {
        throw new Error('sink caído');
      });
      expect(errorOf(() => grants.assertCanCreateRole(ACTOR, ROLE)).code).toBe(
        'RBAC_PRIVILEGE_ESCALATION',
      );
    });
  });

  it('en runtime, el sink es un log con solo los campos del evento', async () => {
    const lines: string[] = [];
    const json = new JsonLogger({
      service: 'api',
      write: (line) => lines.push(line),
      now: () => new Date(0),
    });
    jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((message: unknown) => json.warn(message));
    const event: Omit<NewAuditEvent, 'actor'> = {
      action: 'role.create',
      resourceType: 'role',
      resourceId: null,
      tenantId: 'tenant-a',
      requestId: 'req-1',
      outcome: 'denied',
      reason: 'permission_not_held',
    };

    const module = await Test.createTestingModule({
      imports: [RbacModule.forRoot()],
    }).compile();
    const sink = module.get(AuditSink);
    expect(sink).toBeInstanceOf(LogAuditSink);
    const extra = { permissions: ['roles:read'], email: 'a@example.test' };
    await sink.record({
      ...event,
      ...extra,
      actor: { type: 'user', id: 'usuario-a' },
    } as NewAuditEvent);

    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        time: '1970-01-01T00:00:00.000Z',
        level: 'warn',
        service: 'api',
        msg: 'audit event',
        actorType: 'user',
        actorId: 'usuario-a',
        ...event,
      },
    ]);
  });
});

describe('códigos RBAC_* (contracts/API.md §11.3)', () => {
  it.each<[RbacErrorCode, number]>([
    ['RBAC_SYSTEM_ROLE_IMMUTABLE', 422],
    ['RBAC_PRIVILEGE_ESCALATION', 422],
    ['RBAC_SCOPE_MISMATCH', 422],
    ['RBAC_UNKNOWN_PERMISSION', 422],
    ['RBAC_LAST_ADMIN', 409],
    ['RBAC_ROLE_IN_USE', 409],
  ])('%s responde %i', (code, status) => {
    const error = rbacException(code);
    expect({ code: error.code, status: error.getStatus() }).toEqual({
      code,
      status,
    });
    expect(error.message).toBe(RBAC_ERRORS[code].message);
  });
});
