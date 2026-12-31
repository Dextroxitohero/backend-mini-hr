import {
  createPermissionCatalog,
  resolveEffectivePermissions,
  toPublicAuthorizationContext,
} from './index';
import type {
  AuthorizationContext,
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
  companyAccess: { kind: 'unrestricted' },
};
/** `TENANT` restringida a esas empresas. */
const restrictedTo = (companyIds: string[]): AuthorizationIdentity => ({
  ...TENANT,
  tenantId: 'tenant-a',
  scope: 'tenant',
  companyAccess: { kind: 'restricted', companyIds },
});
const SELF: AuthorizationIdentity = {
  ...TENANT,
  scope: 'self',
  tenantId: 'tenant-a',
};
const PLATFORM: AuthorizationIdentity = {
  ...TENANT,
  scope: 'platform',
  tenantId: null,
  companyAccess: { kind: 'unrestricted' },
};

const role = (
  permissionKeys: string[],
  overrides: Partial<RoleRecord> = {},
): RoleRecord => ({
  id: 'rol-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  name: 'Rol A',
  type: 'custom',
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
    const identity = restrictedTo(['e-2', 'e-1', 'e-2']);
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
      companyAccess: { kind: 'restricted', companyIds: ['e-1', 'e-2'] },
      roles: [{ id: 'rol-a', name: 'Rol A', type: 'custom' }],
      permissions: ['roles:read'],
    });
  });

  it('roles: solo los que aportan algún permiso efectivo, por id', () => {
    const records = [
      role(['roles:read'], { id: 'rol-z', name: 'Z', type: 'system' }),
      role(['roles:read', 'audit:read'], { id: 'rol-b', name: 'B' }),
      role(['roles:read'], { id: 'rol-inactivo', active: false }),
      role(['roles:read'], { id: 'rol-ajeno', tenantId: 'tenant-b' }),
      role([], { id: 'rol-vacio' }),
      role(['platform-roles:read', 'roles:destroy'], { id: 'rol-sin-efecto' }),
      role(['roles:read'], { id: 'rol-sin-asignar' }),
    ];
    const { roles } = resolveEffectivePermissions(
      TENANT,
      records,
      records.slice(0, -1).map(({ id }) => assign({ roleId: id })),
      catalog,
    );
    expect(roles).toEqual([
      { id: 'rol-b', name: 'B', type: 'custom' },
      { id: 'rol-z', name: 'Z', type: 'system' },
    ]);
  });

  it('roles: no repite un id aunque el puerto devuelva el rol dos veces', () => {
    const context = resolveEffectivePermissions(
      TENANT,
      [
        role(['roles:read'], { id: 'rol-b' }),
        role(['audit:read']),
        role(['roles:read'], { id: 'rol-b' }),
      ],
      [assign({ roleId: 'rol-b' }), assign(), assign({ roleId: 'rol-b' })],
      catalog,
    );
    expect(context.roles.map(({ id }) => id)).toEqual(['rol-a', 'rol-b']);
    expect(context.permissions).toEqual(['audit:read', 'roles:read']);
  });

  describe('alcance de empresa (M-1, L-1)', () => {
    const resolve = (identity: AuthorizationIdentity) =>
      resolveEffectivePermissions(identity, [], [], catalog);

    it('sin restricción se conserva como tal', () => {
      expect(resolve(TENANT).companyAccess).toEqual({ kind: 'unrestricted' });
    });

    it('lee las empresas por índice, no con el iterador del array', () => {
      const hostile = (items: string[], iterated: string[]) =>
        Object.assign(items, {
          [Symbol.iterator]: () => iterated.values(),
        });
      expect(resolve(restrictedTo(hostile(['e-1'], []))).companyAccess).toEqual(
        { kind: 'restricted', companyIds: ['e-1'] },
      );
      expect(
        resolve(restrictedTo(hostile(['e-1'], ['e-9']))).companyAccess,
      ).toEqual({ kind: 'restricted', companyIds: ['e-1'] });
      expect(() => resolve(restrictedTo(hostile([], ['e-1'])))).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN' }) as Error,
      );
    });

    it('la forma pública usa [] solo sin restricción', () => {
      const toPublic = (identity: AuthorizationIdentity) =>
        toPublicAuthorizationContext(resolve(identity)).companyIds;
      expect(toPublic(TENANT)).toEqual([]);
      expect(toPublic(PLATFORM)).toEqual([]);
      expect(toPublic(restrictedTo(['e-1']))).toEqual(['e-1']);

      const invalid = {
        ...resolve(TENANT),
        companyAccess: { kind: 'restricted', companyIds: [] },
      } as AuthorizationContext;
      expect(() => toPublicAuthorizationContext(invalid)).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN' }) as Error,
      );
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
    ['sin nombre', TENANT, { name: undefined }],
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
    const companyIds = ['e-2', 'e-1'];
    const identity = restrictedTo(companyIds);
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
    companyIds.push('e-9');
    expect(context.companyAccess).toEqual({
      kind: 'restricted',
      companyIds: ['e-1', 'e-2'],
    });
  });

  it.each<[string, object]>([
    ['sin membershipId', { membershipId: '' }],
    ['sin userId', { userId: undefined }],
    ['de tenant sin tenantId', { tenantId: null }],
    ['de plataforma con tenantId', { scope: 'platform' }],
    ['con scope desconocido', { scope: 'company' }],
    ['sin alcance de empresa', { companyAccess: undefined }],
    ['con companyIds suelto', { companyAccess: undefined, companyIds: [] }],
    [
      'restringida sin empresas (M-1)',
      { companyAccess: { kind: 'restricted', companyIds: [] } },
    ],
    [
      'de plataforma restringida a empresas',
      {
        scope: 'platform',
        tenantId: null,
        companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
      },
    ],
  ])('FORBIDDEN con una identidad %s', (_label, overrides) => {
    const identity = { ...TENANT, ...overrides } as AuthorizationIdentity;
    expect(() => permissionsOf(identity, [role(['roles:read'])])).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }) as Error,
    );
  });
});
