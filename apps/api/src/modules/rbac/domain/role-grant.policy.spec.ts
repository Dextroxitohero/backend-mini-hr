import { createPermissionCatalog } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import {
  checkAdministratorRemains,
  checkRoleAssignment,
  checkRoleCreation,
  checkRoleMutation,
  checkRolePermissionsChange,
  checkRoleRevocation,
} from './role-grant.policy';
import type { GrantableRole, TargetMembership } from './role-grant.policy';

const catalog = createPermissionCatalog([
  [
    { key: 'widgets:read', scope: 'company', description: 'Sintético' },
    { key: 'own-widgets:read', scope: 'self', description: 'Sintético' },
  ],
]);

const actor = (
  permissions: string[],
  overrides: object = {},
): AuthorizationContext => ({
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions,
  ...overrides,
});
const PLATFORM = { scope: 'platform', tenantId: null };
const platformActor = actor(
  ['platform-roles:read', 'platform-permissions:read'],
  PLATFORM,
);

const role = (
  permissionKeys: string[],
  overrides: object = {},
): GrantableRole => ({
  id: 'rol-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  type: 'custom',
  permissionKeys,
  ...overrides,
});
const membership = (
  overrides: Partial<TargetMembership> = {},
): TargetMembership => ({
  membershipId: 'membresia-b',
  userId: 'usuario-b',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  ...overrides,
});
const OWN = { membershipId: 'membresia-a', userId: 'usuario-a' };

const ALLOWED = undefined;

describe('política de roles (BE-05-007 y BE-05-008)', () => {
  describe('crear un rol', () => {
    const create = (
      by: AuthorizationContext,
      permissionKeys: string[],
      scope: 'tenant' | 'platform' = 'tenant',
    ) => checkRoleCreation(by, { scope, permissionKeys }, catalog);

    it.each<[string, string[]]>([
      ['un subconjunto propio', ['roles:read', 'widgets:read']],
      ['claves propias repetidas', ['roles:read', 'roles:read']],
      ['ningún permiso', []],
    ])('permite %s', (_label, keys) => {
      const by = actor(['roles:read', 'widgets:read', 'audit:read']);
      expect(create(by, keys)).toBe(ALLOWED);
    });

    it('deniega una clave que el actor no tiene', () => {
      expect(
        create(actor(['roles:read']), ['roles:read', 'audit:read']),
      ).toEqual({ reason: 'permission_not_held' });
    });

    it('deniega un permiso de plataforma, aunque el actor lo declare', () => {
      const by = actor(['platform-roles:read']);
      expect(create(by, ['platform-roles:read'])).toEqual({
        reason: 'platform_permission_in_tenant_role',
      });
    });

    it('deniega las claves desconocidas y las lista una vez, antes que el resto', () => {
      const keys = ['x:read', 'audit:read', 'y:read', 'x:read'];
      expect(create(actor(['x:read']), keys)).toEqual({
        reason: 'unknown_permission',
        unknownKeys: ['x:read', 'y:read'],
      });
    });

    it.each([
      ['plataforma', platformActor],
      ['tenant', actor([])],
    ])('deniega un rol de plataforma desde %s', (_label, by) => {
      expect(create(by, [], 'platform')).toEqual({
        reason: 'platform_role_read_only',
      });
    });
  });

  describe('cambiar los permisos de un rol', () => {
    const change = (current: string[], next: string[]) =>
      checkRolePermissionsChange(
        actor(['roles:read', 'roles:update']),
        role(current),
        next,
        catalog,
      );

    it.each<[string, string[], string[]]>([
      ['conservar una clave no poseída', ['audit:read'], ['audit:read']],
      ['quitar una clave no poseída', ['audit:read', 'roles:read'], []],
      [
        'añadir una propia y conservar una no poseída',
        ['audit:read'],
        ['audit:read', 'roles:read'],
      ],
    ])('permite %s', (_label, current, next) => {
      expect(change(current, next)).toBe(ALLOWED);
    });

    it('deniega añadir una clave que el actor no tiene', () => {
      expect(change(['roles:read'], ['roles:read', 'audit:read'])).toEqual({
        reason: 'permission_not_held',
      });
    });

    it('valida el conjunto completo, también lo que el rol ya tenía', () => {
      expect(change(['x:read'], ['x:read'])).toEqual({
        reason: 'unknown_permission',
        unknownKeys: ['x:read'],
      });
      expect(change(['platform-roles:read'], ['platform-roles:read'])).toEqual({
        reason: 'platform_permission_in_tenant_role',
      });
    });

    it('aplica las reglas de edición del rol', () => {
      const by = actor(['roles:read']);
      expect(
        checkRolePermissionsChange(by, role([], PLATFORM), [], catalog),
      ).toEqual({ reason: 'out_of_scope' });
    });
  });

  describe('editar o eliminar un rol', () => {
    it.each<[string, AuthorizationContext, object, string | undefined]>([
      ['del propio tenant', actor([]), {}, ALLOWED],
      ['de otro tenant', actor([]), { tenantId: 'tenant-b' }, 'out_of_scope'],
      [
        'de plataforma, desde un tenant: no se revela',
        actor([]),
        PLATFORM,
        'out_of_scope',
      ],
      [
        'de plataforma, desde plataforma',
        platformActor,
        PLATFORM,
        'platform_role_read_only',
      ],
      ['de tenant, desde plataforma', platformActor, {}, 'out_of_scope'],
      [
        'de tenant, desde self',
        actor([], { scope: 'self' }),
        {},
        'actor_scope_not_allowed',
      ],
      ['de ámbito inválido', actor([]), { scope: 'x' }, 'invalid_input'],
      ['de tipo inválido', actor([]), { type: undefined }, 'invalid_input'],
    ])('%s', (_label, by, overrides, reason) => {
      expect(checkRoleMutation(by, role([], overrides))?.reason).toBe(reason);
    });
  });

  describe('roles de sistema (BE-05-008)', () => {
    const SYSTEM = { type: 'system' };
    const everything = actor(['roles:update', 'roles:delete', 'audit:read']);
    const restricted = actor(['roles:update'], {
      companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
    });
    /** [editar o eliminar, cambiar permisos]: siempre el mismo resultado. */
    const both = (
      by: AuthorizationContext,
      overrides: object,
      next: string[] = [],
    ) => {
      const target = role(['audit:read'], overrides);
      return [
        checkRoleMutation(by, target)?.reason,
        checkRolePermissionsChange(by, target, next, catalog)?.reason,
      ];
    };
    const IMMUTABLE = ['system_role_immutable', 'system_role_immutable'];

    it('no se modifican, aunque el actor tenga todos los permisos', () => {
      expect(both(everything, SYSTEM)).toEqual(IMMUTABLE);
      // Tampoco si el conjunto de permisos no cambia.
      expect(both(everything, SYSTEM, ['audit:read'])).toEqual(IMMUTABLE);
      expect(both(everything, { type: 'custom' })).toEqual([ALLOWED, ALLOWED]);
    });

    it.each<[string, AuthorizationContext, string[]]>([
      ['un actor restringido a empresas', restricted, []],
      ['una clave no poseída', actor([]), ['roles:read']],
      ['una clave desconocida', actor([]), ['x:read']],
      ['una clave de plataforma', actor([]), ['platform-roles:read']],
    ])('se comprueba antes que %s', (_label, by, next) => {
      expect(both(by, SYSTEM, next)).toEqual(IMMUTABLE);
    });

    const FOREIGN = { tenantId: 'tenant-b' };
    it.each<[string, AuthorizationContext, object, string]>([
      ['de otro tenant', everything, { ...SYSTEM, ...FOREIGN }, 'out_of_scope'],
      [
        'de otro tenant, con un actor restringido',
        restricted,
        { ...SYSTEM, ...FOREIGN },
        'out_of_scope',
      ],
      [
        'custom de otro tenant, con un actor restringido',
        restricted,
        FOREIGN,
        'out_of_scope',
      ],
      ['de plataforma', everything, { ...SYSTEM, ...PLATFORM }, 'out_of_scope'],
      [
        'de plataforma, con un actor restringido',
        restricted,
        { ...SYSTEM, ...PLATFORM },
        'out_of_scope',
      ],
      [
        'de plataforma, desde plataforma',
        platformActor,
        { ...SYSTEM, ...PLATFORM },
        'platform_role_read_only',
      ],
    ])('tenant y plataforma van antes: rol %s', (_label, by, data, reason) => {
      expect(both(by, data)).toEqual([reason, reason]);
    });

    it('sí se asignan y se revocan', () => {
      const target = role(['audit:read'], SYSTEM);
      const to = membership();
      expect(checkRoleAssignment(everything, target, to, catalog)).toBe(
        ALLOWED,
      );
      expect(checkRoleRevocation(everything, target, to)).toBe(ALLOWED);
    });
  });

  it.each<[unknown, string | undefined]>([
    [2, ALLOWED],
    [1, ALLOWED],
    [0, 'last_administrator'],
    [-1, 'last_administrator'],
    [NaN, 'last_administrator'],
    [undefined, 'last_administrator'],
  ])('con %s administradores restantes: %s', (remaining, reason) => {
    expect(checkAdministratorRemains(remaining as number)?.reason).toBe(reason);
  });

  describe('asignar un rol', () => {
    const assign = (
      by: AuthorizationContext,
      target: GrantableRole,
      to: TargetMembership,
    ) => checkRoleAssignment(by, target, to, catalog)?.reason;
    const reader = actor(['roles:read', 'own-widgets:read']);

    it.each<[string, string[], Partial<TargetMembership>]>([
      ['a otro usuario, con permisos propios', ['roles:read'], {}],
      ['a otro usuario, sin permisos', [], {}],
      ['a uno mismo, sin permisos nuevos', ['own-widgets:read'], OWN],
    ])('permite asignarlo %s', (_label, keys, to) => {
      expect(assign(reader, role(keys), membership(to))).toBe(ALLOWED);
    });

    it.each<[string, Partial<TargetMembership>]>([
      ['a otro usuario', {}],
      ['a uno mismo', OWN],
    ])('deniega un rol con permisos no poseídos %s', (_label, to) => {
      const target = role(['roles:read', 'audit:read']);
      expect(assign(reader, target, membership(to))).toBe(
        'permission_not_held',
      );
    });

    it('deniega un rol con una clave que ya no está en el catálogo', () => {
      const by = actor(['x:read']);
      expect(assign(by, role(['x:read']), membership())).toBe(
        'permission_not_held',
      );
    });

    it('deniega un rol de tenant en una membresía de plataforma', () => {
      const platformMembership = membership({ tenantId: null });
      expect(assign(platformActor, role([]), platformMembership)).toBe(
        'scope_mismatch',
      );
    });

    it('nadie se autoasigna un rol de plataforma', () => {
      const own = membership({ ...OWN, tenantId: null });
      expect(assign(platformActor, role([], PLATFORM), own)).toBe(
        'platform_role_self_assignment',
      );
    });

    it.each<[string, Partial<TargetMembership>]>([
      ['a otro usuario', {}],
      ['a uno mismo', OWN],
    ])(
      'desde un tenant, un rol de plataforma no se revela al asignarlo %s',
      (_label, to) => {
        for (const permissionKeys of [[], undefined]) {
          const target = role([], { ...PLATFORM, permissionKeys });
          expect(assign(reader, target, membership(to))).toBe('out_of_scope');
        }
      },
    );

    it('no se asignan roles de plataforma a otro usuario', () => {
      const to = membership({ tenantId: null });
      expect(assign(reader, role([], PLATFORM), to)).toBe('out_of_scope');
      expect(assign(platformActor, role([], PLATFORM), to)).toBe(
        'actor_scope_not_allowed',
      );
    });

    it('un contexto self o de plataforma no asigna roles de tenant', () => {
      const self = actor([], { scope: 'self' });
      expect(assign(self, role([]), membership())).toBe(
        'actor_scope_not_allowed',
      );
      expect(assign(platformActor, role([]), membership())).toBe(
        'out_of_scope',
      );
    });

    it('un rol o una membresía de otro tenant quedan fuera de alcance', () => {
      const foreign = { tenantId: 'tenant-b' };
      expect(assign(reader, role([], foreign), membership())).toBe(
        'out_of_scope',
      );
      expect(assign(reader, role([]), membership(foreign))).toBe(
        'out_of_scope',
      );
      expect(assign(reader, role([]), membership({ tenantId: null }))).toBe(
        'out_of_scope',
      );
      expect(
        assign(reader, role([]), membership({ tenantId: undefined })),
      ).toBe('out_of_scope');
    });

    it.each<[string, object, object]>([
      ['rol de plataforma con tenantId', { scope: 'platform' }, {}],
      ['rol sin lista de permisos', { permissionKeys: undefined }, {}],
      ['membresía sin usuario', {}, { userId: undefined }],
    ])('deniega datos fuera de tipo: %s', (_label, roleData, to) => {
      expect(assign(reader, role([], roleData), membership(to))).toBe(
        'invalid_input',
      );
    });
  });

  describe('revocar un rol', () => {
    const revoke = (
      by: AuthorizationContext,
      roleData: object = {},
      to: Partial<TargetMembership> = {},
    ) =>
      checkRoleRevocation(by, role(['audit:read'], roleData), membership(to))
        ?.reason;

    it('permite revocar un rol con permisos no poseídos, también a uno mismo', () => {
      expect(revoke(actor([]))).toBe(ALLOWED);
      expect(revoke(actor([]), {}, OWN)).toBe(ALLOWED);
    });

    it.each<
      [string, AuthorizationContext, object, Partial<TargetMembership>, string]
    >([
      ['un rol de plataforma', actor([]), PLATFORM, {}, 'out_of_scope'],
      [
        'un rol de otro tenant',
        actor([]),
        { tenantId: 'tenant-b' },
        {},
        'out_of_scope',
      ],
      [
        'a una membresía de otro tenant',
        actor([]),
        {},
        { tenantId: 'tenant-b' },
        'out_of_scope',
      ],
      [
        'a una membresía de plataforma',
        actor([]),
        {},
        { tenantId: null },
        'out_of_scope',
      ],
      [
        'desde self',
        actor([], { scope: 'self' }),
        {},
        {},
        'actor_scope_not_allowed',
      ],
    ])('deniega revocar %s', (_label, by, roleData, to, reason) => {
      expect(revoke(by, roleData, to)).toBe(reason);
    });
  });

  describe('actor restringido a empresas (D-11)', () => {
    const only = (...companyIds: string[]) =>
      ({ kind: 'restricted', companyIds }) as const;
    const by = actor(['roles:read'], { companyAccess: only('e-1', 'e-2') });
    const everywhere = actor(['roles:read']);
    /** Mismo resultado esperado al asignar y al revocar. */
    const both = (from: AuthorizationContext, companyAccess: unknown) => {
      const to = membership({ companyAccess: companyAccess as never });
      return [
        checkRoleAssignment(from, role(['roles:read']), to, catalog)?.reason,
        checkRoleRevocation(from, role(['roles:read']), to)?.reason,
      ];
    };

    it.each<[string, unknown]>([
      ['una de sus empresas', only('e-2')],
      ['sus mismas empresas, en otro orden', only('e-2', 'e-1')],
    ])('asigna y revoca a una membresía con %s', (_label, access) => {
      expect(both(by, access)).toEqual([ALLOWED, ALLOWED]);
    });

    it.each<[string, unknown]>([
      ['sin restricción', { kind: 'unrestricted' }],
      ['con una empresa ajena', only('e-9')],
      ['con una propia y una ajena', only('e-1', 'e-9')],
      ['restringida sin empresas', only()],
      ['sin companyAccess', undefined],
      [
        'sin restricción, pero con lista',
        { ...only('e-1'), kind: 'unrestricted' },
      ],
    ])('no asigna ni revoca a una membresía %s', (_label, access) => {
      expect(both(by, access)).toEqual([
        'company_not_held',
        'company_not_held',
      ]);
    });

    it.each<[string, unknown]>([
      ['sin restricción', { kind: 'unrestricted' }],
      ['restringida', only('e-9')],
      ['restringida sin empresas', only()],
    ])(
      'un actor sin restricción asigna y revoca a una membresía %s',
      (_label, access) => {
        expect(both(everywhere, access)).toEqual([ALLOWED, ALLOWED]);
      },
    );

    it('tener la empresa no exime de tener los permisos del rol', () => {
      const to = membership({ companyAccess: only('e-1') });
      expect(
        checkRoleAssignment(by, role(['audit:read']), to, catalog),
      ).toEqual({ reason: 'permission_not_held' });
    });

    it('no crea roles, ni con permisos propios ni vacíos', () => {
      for (const permissionKeys of [['roles:read'], []]) {
        const newRole = { scope: 'tenant', permissionKeys } as const;
        expect(checkRoleCreation(by, newRole, catalog)).toEqual({
          reason: 'company_restricted_actor',
        });
        expect(checkRoleCreation(everywhere, newRole, catalog)).toBe(ALLOWED);
      }
    });

    it('no edita ni elimina roles; sin restricción, sí', () => {
      expect(checkRoleMutation(by, role([]))).toEqual({
        reason: 'company_restricted_actor',
      });
      expect(checkRoleMutation(everywhere, role([]))).toBe(ALLOWED);
    });

    it('una membresía fuera de alcance se deniega antes que lo demás', () => {
      const to = membership({ companyAccess: only('e-9') });
      for (const target of [
        role(['audit:read']),
        role([], PLATFORM),
        role([], { tenantId: 'tenant-b' }),
        role([], { permissionKeys: undefined }),
      ]) {
        const denied = { reason: 'company_not_held' };
        expect(checkRoleAssignment(by, target, to, catalog)).toEqual(denied);
        expect(checkRoleRevocation(by, target, to)).toEqual(denied);
      }
    });

    it('no cambia los permisos de un rol, tampoco para quitarlos', () => {
      const current = role(['audit:read']);
      for (const next of [['audit:read', 'roles:read'], ['audit:read'], []]) {
        expect(checkRolePermissionsChange(by, current, next, catalog)).toEqual({
          reason: 'company_restricted_actor',
        });
        expect(
          checkRolePermissionsChange(everywhere, current, next, catalog),
        ).toBe(ALLOWED);
      }
    });
  });

  it('deniega un contexto fuera de tipo en todas las operaciones', () => {
    const invalid = actor(['roles:read'], { tenantId: null });
    const denied = { reason: 'invalid_input' };
    const target = role([]);
    expect(checkRoleMutation(invalid, target)).toEqual(denied);
    expect(checkRoleRevocation(invalid, target, membership())).toEqual(denied);
    expect(
      checkRoleCreation(
        invalid,
        { scope: 'tenant', permissionKeys: [] },
        catalog,
      ),
    ).toEqual(denied);
    expect(checkRolePermissionsChange(invalid, target, [], catalog)).toEqual(
      denied,
    );
    expect(checkRoleAssignment(invalid, target, membership(), catalog)).toEqual(
      denied,
    );
  });

  it('deniega permissionKeys fuera de tipo', () => {
    const by = actor(['roles:read']);
    const next = 'roles:read' as unknown as string[];
    expect(checkRolePermissionsChange(by, role([]), next, catalog)).toEqual({
      reason: 'invalid_input',
    });
  });

  it('es determinista y no modifica sus entradas', () => {
    const inputs = {
      by: actor(['roles:read', 'audit:read']),
      target: role(['widgets:read', 'audit:read']),
      next: ['roles:read', 'widgets:read', 'roles:read'],
      to: membership(),
    };
    const before = structuredClone(inputs);
    const run = () => [
      checkRolePermissionsChange(
        inputs.by,
        inputs.target,
        inputs.next,
        catalog,
      ),
      checkRoleAssignment(inputs.by, inputs.target, inputs.to, catalog),
    ];
    const first = run();
    expect(first).toEqual([ALLOWED, { reason: 'permission_not_held' }]);
    expect(run()).toEqual(first);
    expect(inputs).toEqual(before);
  });
});
