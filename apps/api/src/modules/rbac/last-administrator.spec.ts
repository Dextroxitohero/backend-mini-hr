import { createPermissionCatalog } from '@app/authz';
import type {
  AuthorizationContext,
  CompanyAccess,
  RoleAssignmentRecord,
  RoleRecord,
} from '@app/authz';
import { AppException, RequestContext } from '@app/common';
import { ActiveAdministratorRepository } from './active-administrator.repository';
import type { ExcludedAssignment } from './active-administrator.repository';
import { isAdministratorRole } from './domain/administrator-role';
import { RoleGrantAuthorizer } from './role-grant.authorizer';

const ACTOR: AuthorizationContext = {
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions: ['role-assignments:delete'],
};
const RESTRICTED_ACTOR: AuthorizationContext = {
  ...ACTOR,
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
};

const role = (id: string, overrides: Partial<RoleRecord> = {}): RoleRecord => ({
  id,
  scope: 'tenant',
  tenantId: 'tenant-a',
  name: id,
  type: 'system',
  active: true,
  permissionKeys: [
    'roles:update',
    'role-assignments:create',
    'role-assignments:delete',
  ],
  ...overrides,
});
const ADMIN = role('admin');
const ADMIN_2 = role('admin-2');
const INACTIVE = role('inactivo', { active: false });
const CUSTOM = role('custom', { type: 'custom' });
const FOREIGN = role('admin-b', { tenantId: 'tenant-b' });
const READER = role('lector', { permissionKeys: ['roles:read'] });
const ROLES = [ADMIN, ADMIN_2, INACTIVE, CUSTOM, READER, FOREIGN];

const UNRESTRICTED: CompanyAccess = { kind: 'unrestricted' };
const RESTRICTED: CompanyAccess = { kind: 'restricted', companyIds: ['e-1'] };

const membership = (
  membershipId: string,
  {
    tenantId = 'tenant-a',
    companyAccess = UNRESTRICTED,
  }: { tenantId?: string; companyAccess?: CompanyAccess } = {},
) => ({
  membershipId,
  userId: `usuario-de-${membershipId}`,
  tenantId,
  companyAccess,
});

/** Asignación con el alcance de empresa de su membresía. */
type StoredAssignment = RoleAssignmentRecord & {
  readonly companyAccess: CompanyAccess;
};

/** Implementación de referencia del puerto; en runtime no hay ninguna. */
class InMemoryAdministrators extends ActiveAdministratorRepository {
  constructor(private readonly assignments: readonly StoredAssignment[]) {
    super();
  }

  countActiveAdministrators(
    tenantId: string,
    { excludingMembershipId, excludingRoleId }: ExcludedAssignment,
  ): Promise<number> {
    const administrators = this.assignments.filter(
      (assignment) =>
        assignment.tenantId === tenantId &&
        assignment.companyAccess.kind === 'unrestricted' &&
        !(
          assignment.membershipId === excludingMembershipId &&
          assignment.roleId === excludingRoleId
        ) &&
        ROLES.some(
          (candidate) =>
            candidate.id === assignment.roleId &&
            isAdministratorRole(candidate),
        ),
    );
    return Promise.resolve(
      new Set(administrators.map(({ membershipId }) => membershipId)).size,
    );
  }
}

type Assigned = readonly [
  membershipId: string,
  role: RoleRecord,
  companyAccess?: CompanyAccess,
];

/** Revoca `target` a `from` con estas asignaciones vigentes. */
function setup(assigned: readonly Assigned[]) {
  const assignments = assigned.map(
    ([membershipId, { id, tenantId }, companyAccess = UNRESTRICTED]) => ({
      membershipId,
      roleId: id,
      tenantId,
      companyAccess,
    }),
  );
  const administrators = new InMemoryAdministrators(assignments);
  const count = jest.spyOn(administrators, 'countActiveAdministrators');
  const record = jest.fn().mockResolvedValue(undefined);
  const grants = new RoleGrantAuthorizer(createPermissionCatalog([]), {
    record,
  });
  const revoke = (
    target: RoleRecord,
    from = membership('m-1'),
    by: AuthorizationContext = ACTOR,
  ) =>
    grants.assertAdministratorRemains(by, target, from, {
      assigned: assignments.some(
        ({ membershipId, roleId }) =>
          membershipId === from.membershipId && roleId === target.id,
      ),
      administrators,
    });
  return { revoke, count, record };
}

async function errorOf(attempt: Promise<void>): Promise<AppException> {
  const error: unknown = await attempt.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (error instanceof AppException) return error;
  throw new Error('No se denegó', { cause: error });
}

describe('último administrador activo (BE-05-008)', () => {
  it('no se revoca al único administrador: 409, y se audita', async () => {
    const { revoke, count, record } = setup([['m-1', ADMIN]]);
    const error = await RequestContext.run({ requestId: 'req-1' }, () =>
      errorOf(revoke(ADMIN)),
    );
    expect({ status: error.getStatus(), code: error.code }).toEqual({
      status: 409,
      code: 'RBAC_LAST_ADMIN',
    });
    expect(error.details).toBeUndefined();
    expect(count.mock.calls).toEqual([
      ['tenant-a', { excludingMembershipId: 'm-1', excludingRoleId: 'admin' }],
    ]);
    expect(record.mock.calls).toEqual([
      [
        {
          actor: { type: 'user', id: 'usuario-a' },
          tenantId: 'tenant-a',
          requestId: 'req-1',
          action: 'role-assignment.delete',
          resourceType: 'role-assignment',
          resourceId: 'm-1/admin',
          outcome: 'denied',
          reason: 'last_administrator',
        },
      ],
    ]);
  });

  it.each<[string, Assigned[]]>([
    [
      'la membresía solo conserva un rol que no es administrador',
      [['m-1', READER]],
    ],
    ['otra membresía tiene un rol administrador inactivo', [['m-2', INACTIVE]]],
    ['otra tiene un rol custom con los tres permisos', [['m-2', CUSTOM]]],
    ['solo queda un administrador de otro tenant', [['m-9', FOREIGN]]],
    [
      'el otro administrador está restringido a empresas',
      [['m-2', ADMIN, RESTRICTED]],
    ],
  ])('409 si %s', async (_label, others) => {
    const { revoke } = setup([['m-1', ADMIN], ...others]);
    expect((await errorOf(revoke(ADMIN))).code).toBe('RBAC_LAST_ADMIN');
  });

  it.each<[string, Assigned[]]>([
    ['otra membresía tiene el mismo rol', [['m-2', ADMIN]]],
    ['otra membresía tiene otro rol administrador', [['m-2', ADMIN_2]]],
    ['la membresía conserva otro rol administrador', [['m-1', ADMIN_2]]],
  ])('se revoca si %s', async (_label, others) => {
    const { revoke, count, record } = setup([['m-1', ADMIN], ...others]);
    await expect(revoke(ADMIN)).resolves.toBeUndefined();
    expect(count).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });

  it.each([
    ['custom', CUSTOM],
    ['inactivo', INACTIVE],
  ])(
    'revocar un rol %s no quita administradores: se permite sin contar',
    async (_label, target) => {
      const { revoke, count } = setup([['m-1', target]]);
      await expect(revoke(target)).resolves.toBeUndefined();
      expect(count).not.toHaveBeenCalled();
    },
  );

  describe('membresía restringida a empresas: no cuenta (§11.5, D-11)', () => {
    const from = membership('m-1', { companyAccess: RESTRICTED });

    it.each<[string, Assigned[]]>([
      ['si queda un administrador sin restricción', [['m-2', ADMIN_2]]],
      // El tenant ya estaba sin administración: revocar no lo empeora.
      ['aunque no quede ninguno sin restricción', []],
      ['aunque solo quede otra restringida', [['m-2', ADMIN_2, RESTRICTED]]],
    ])('se le revoca sin contar %s', async (_label, others) => {
      const { revoke, count, record } = setup([
        ['m-1', ADMIN, RESTRICTED],
        ...others,
      ]);
      await expect(revoke(ADMIN, from)).resolves.toBeUndefined();
      expect(count).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    });

    it('tampoco cuenta si se quedó sin empresas', async () => {
      const none: CompanyAccess = { kind: 'restricted', companyIds: [] };
      const { revoke, count } = setup([['m-1', ADMIN, none]]);
      const empty = membership('m-1', { companyAccess: none });
      await expect(revoke(ADMIN, empty)).resolves.toBeUndefined();
      expect(count).not.toHaveBeenCalled();
    });

    it('sigue comprobando antes el alcance del actor', async () => {
      const outside = membership('m-1', {
        companyAccess: { kind: 'restricted', companyIds: ['e-9'] },
      });
      const { revoke } = setup([['m-1', ADMIN, outside.companyAccess]]);
      const error = await errorOf(revoke(ADMIN, outside, RESTRICTED_ACTOR));
      expect(error.code).toBe('NOT_FOUND');
    });

    it.each<[string, unknown]>([
      ['sin alcance', undefined],
      ['con un alcance desconocido', { kind: 'otro' }],
    ])('una membresía %s no se libra del recuento', async (_label, access) => {
      const companyAccess = access as CompanyAccess;
      const { revoke } = setup([['m-1', ADMIN]]);
      const invalid = { ...membership('m-1'), companyAccess };
      expect((await errorOf(revoke(ADMIN, invalid))).code).toBe(
        'RBAC_LAST_ADMIN',
      );
    });
  });

  it('si la asignación ya no existe, se permite sin contar', async () => {
    // Sin administradores: contar daría 409 en vez del 204 idempotente.
    const { revoke, count, record } = setup([]);
    await expect(revoke(ADMIN)).resolves.toBeUndefined();
    expect(count).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it.each<
    [
      string,
      RoleRecord,
      ReturnType<typeof membership>,
      AuthorizationContext,
      string,
    ]
  >([
    ['rol de otro tenant', FOREIGN, membership('m-1'), ACTOR, 'NOT_FOUND'],
    [
      'membresía de otro tenant',
      ADMIN,
      membership('m-1', { tenantId: 'tenant-b' }),
      ACTOR,
      'NOT_FOUND',
    ],
    [
      'membresía fuera de las empresas del actor',
      ADMIN,
      membership('m-1'),
      RESTRICTED_ACTOR,
      'NOT_FOUND',
    ],
    [
      'rol de plataforma',
      role('admin', { scope: 'platform', tenantId: null }),
      membership('m-1'),
      ACTOR,
      'NOT_FOUND',
    ],
  ])(
    'el alcance va antes que el último administrador: %s',
    async (_label, target, from, by, code) => {
      const { revoke, count } = setup([['m-1', target]]);
      expect((await errorOf(revoke(target, from, by))).code).toBe(code);
      expect(count).not.toHaveBeenCalled();
    },
  );

  it('si el recuento falla, no se permite revocar', async () => {
    const { revoke, count } = setup([
      ['m-1', ADMIN],
      ['m-2', ADMIN],
    ]);
    count.mockRejectedValue(new AppException('SERVICE_UNAVAILABLE'));
    expect((await errorOf(revoke(ADMIN))).code).toBe('SERVICE_UNAVAILABLE');
  });
});
