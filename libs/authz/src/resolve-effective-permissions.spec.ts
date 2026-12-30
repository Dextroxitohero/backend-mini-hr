import { createPermissionCatalog, resolveEffectivePermissions } from './index';
import type {
  AuthorizationIdentity,
  RoleAssignmentRecord,
  RoleRecord,
} from './index';

const catalog = createPermissionCatalog([
  [
    { key: 'widgets:read', scope: 'company', description: 'Sintético' },
    { key: 'own-widgets:read', scope: 'self', description: 'Sintético' },
  ],
]);

const TENANT: AuthorizationIdentity = {
  userId: 'usuario-a',
  membershipId: 'membresia-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyIds: [],
};
const SELF: AuthorizationIdentity = {
  ...TENANT,
  scope: 'self',
  tenantId: 'tenant-a',
};
const PLATFORM: AuthorizationIdentity = {
  ...TENANT,
  scope: 'platform',
  tenantId: null,
};

const role = (
  permissionKeys: string[],
  overrides: Partial<RoleRecord> = {},
): RoleRecord => ({
  id: 'rol-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  active: true,
  permissionKeys,
  ...overrides,
});
const platformRole = (permissionKeys: string[]) =>
  role(permissionKeys, { scope: 'platform', tenantId: null });

const assign = (
  overrides: Partial<RoleAssignmentRecord> = {},
): RoleAssignmentRecord => ({
  membershipId: 'membresia-a',
  roleId: 'rol-a',
  tenantId: 'tenant-a',
  ...overrides,
});

const permissionsOf = (
  identity: AuthorizationIdentity,
  roles: RoleRecord[],
  // Por defecto, todos los roles están asignados a la membresía.
  assignments = roles.map(({ id }) =>
    assign({ roleId: id, tenantId: identity.tenantId }),
  ),
) =>
  resolveEffectivePermissions(identity, roles, assignments, catalog)
    .permissions;

/** Una clave de cada ámbito y una desconocida. */
const ALL_SCOPES = [
  'platform-roles:read',
  'roles:read',
  'widgets:read',
  'own-widgets:read',
  'roles:destroy',
];

describe('resolveEffectivePermissions (BE-05-004)', () => {
  it('une los roles activos, sin duplicados y en orden estable', () => {
    const roles = [
      role(['roles:read', 'audit:read', 'roles:read']),
      role(['widgets:read', 'audit:read'], { id: 'rol-b' }),
    ];
    const expected = ['audit:read', 'roles:read', 'widgets:read'];
    expect(permissionsOf(TENANT, roles)).toEqual(expected);
    expect(permissionsOf(TENANT, [...roles].reverse())).toEqual(expected);
  });

  it('devuelve solo los campos del contexto, con empresas sin repetir', () => {
    const identity = { ...TENANT, companyIds: ['e-2', 'e-1', 'e-2'] };
    expect(
      resolveEffectivePermissions(
        identity,
        [role(['roles:read'])],
        [assign()],
        catalog,
      ),
    ).toEqual({
      userId: 'usuario-a',
      scope: 'tenant',
      tenantId: 'tenant-a',
      companyIds: ['e-1', 'e-2'],
      permissions: ['roles:read'],
    });
  });

  it.each<[string, AuthorizationIdentity, RoleRecord, string[]]>([
    [
      'tenant: descarta plataforma y desconocidas',
      TENANT,
      role(ALL_SCOPES),
      ['own-widgets:read', 'roles:read', 'widgets:read'],
    ],
    [
      'plataforma: descarta tenant, empresa, self y desconocidas',
      PLATFORM,
      platformRole(ALL_SCOPES),
      ['platform-roles:read'],
    ],
    [
      'self: solo permisos self de un rol de tenant',
      SELF,
      role(ALL_SCOPES),
      ['own-widgets:read'],
    ],
  ])('%s', (_label, identity, record, expected) => {
    expect(permissionsOf(identity, [record])).toEqual(expected);
  });

  it.each<[string, AuthorizationIdentity, Partial<RoleRecord>]>([
    ['inactivo', TENANT, { active: false }],
    ['con active fuera de tipo', TENANT, { active: 'no' as never }],
    ['de otro tenant', TENANT, { tenantId: 'tenant-b' }],
    ['de otro tenant, en self', SELF, { tenantId: 'tenant-b' }],
    ['de tenant sin tenantId', TENANT, { tenantId: null }],
    ['de ámbito plataforma', TENANT, { scope: 'platform' }],
    ['de tenant en plataforma', PLATFORM, {}],
    ['de tenant sin tenantId, en plataforma', PLATFORM, { tenantId: null }],
    [
      'con permissionKeys fuera de tipo',
      TENANT,
      { permissionKeys: [1, 'roles:read'] as never },
    ],
  ])('ignora un rol %s', (_label, identity, overrides) => {
    expect(permissionsOf(identity, [role(ALL_SCOPES, overrides)])).toEqual([]);
  });

  it.each<[string, RoleAssignmentRecord[]]>([
    ['sin asignar', []],
    ['de otra membresía', [assign({ membershipId: 'membresia-b' })]],
    ['de otro rol', [assign({ roleId: 'rol-b' })]],
    ['de otro tenant', [assign({ tenantId: 'tenant-b' })]],
  ])('ignora un rol con una asignación: %s', (_label, assignments) => {
    expect(permissionsOf(TENANT, [role(ALL_SCOPES)], assignments)).toEqual([]);
  });

  it('no modifica las entradas ni comparte sus arrays', () => {
    const identity = { ...TENANT, companyIds: ['e-2', 'e-1'] };
    const roles = [role(['roles:read', 'audit:read'])];
    const assignments = [assign()];
    const before = structuredClone({ identity, roles, assignments });

    const context = resolveEffectivePermissions(
      identity,
      roles,
      assignments,
      catalog,
    );
    expect({ identity, roles, assignments }).toEqual(before);
    expect(context.companyIds).not.toBe(identity.companyIds);
  });

  it.each<[string, object]>([
    ['sin membershipId', { membershipId: '' }],
    ['sin userId', { userId: undefined }],
    ['de tenant sin tenantId', { tenantId: null }],
    ['de plataforma con tenantId', { scope: 'platform' }],
    ['con scope desconocido', { scope: 'company' }],
    ['sin companyIds', { companyIds: undefined }],
  ])('FORBIDDEN con una identidad %s', (_label, overrides) => {
    const identity = { ...TENANT, ...overrides } as AuthorizationIdentity;
    expect(() => permissionsOf(identity, [role(['roles:read'])])).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }) as Error,
    );
  });
});
