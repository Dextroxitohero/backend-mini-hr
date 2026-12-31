import {
  AccessPolicy,
  assertSameTenant,
  createPermissionCatalog,
} from './index';
import type { AccessResource, AuthorizationContext } from './index';

const policy: AccessPolicy = new AccessPolicy(
  createPermissionCatalog([
    [
      { key: 'widgets:read', scope: 'company', description: 'Sintético' },
      { key: 'own-widgets:read', scope: 'self', description: 'Sintético' },
    ],
  ]),
);

const W = 'widgets:read';
const OWN = 'own-widgets:read';
const P = 'platform-roles:read';

/** Sin argumentos, sin restricción de empresa. */
const tenant = (...companyIds: string[]): AuthorizationContext => ({
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess:
    companyIds.length > 0
      ? { kind: 'restricted', companyIds }
      : { kind: 'unrestricted' },
  roles: [],
  permissions: [W, OWN, 'roles:destroy', P],
});
const self = (...companyIds: string[]): AuthorizationContext => ({
  ...tenant(...companyIds),
  scope: 'self',
  tenantId: 'tenant-a',
});
const platform: AuthorizationContext = {
  ...tenant(),
  scope: 'platform',
  tenantId: null,
  companyAccess: { kind: 'unrestricted' },
};

const resource = (overrides: object = {}): AccessResource => ({
  tenantId: 'tenant-a',
  ...overrides,
});
const mine = { ownerUserId: 'usuario-a' };
const foreign = { ownerUserId: 'usuario-b' };

describe('AccessPolicy.can (BE-05-004)', () => {
  it.each<[string, AuthorizationContext, string, boolean]>([
    ['permiso concedido', tenant(), W, true],
    ['permiso no concedido', tenant(), 'roles:read', false],
    ['permiso fuera del catálogo', tenant(), 'roles:destroy', false],
    ['permiso de plataforma en tenant', tenant(), P, false],
    ['permiso de plataforma en plataforma', platform, P, true],
    ['permiso de tenant en plataforma', platform, W, false],
    ['permiso de empresa en self', self(), W, false],
    ['permiso self en self', self(), OWN, true],
  ])('sin recurso, %s', (_label, context, permission, expected) => {
    expect(policy.can(context, permission)).toBe(expected);
  });

  it('un recurso no concede un permiso que falta', () => {
    expect(policy.can(tenant(), 'roles:read', resource())).toBe(false);
  });

  it.each<[string, AuthorizationContext, string, object, boolean]>([
    ['del propio tenant', tenant(), W, {}, true],
    ['de otro tenant', tenant(), W, { tenantId: 'tenant-b' }, false],
    ['de plataforma desde tenant', tenant(), W, { tenantId: null }, false],
    ['de plataforma', platform, P, { tenantId: null }, true],
    ['de tenant desde plataforma', platform, P, {}, false],
    // Empresa
    [
      'de una empresa, sin restricción',
      tenant(),
      W,
      { companyId: 'e-1' },
      true,
    ],
    ['de empresa propia', tenant('e-1', 'e-2'), W, { companyId: 'e-2' }, true],
    ['de empresa ajena', tenant('e-1'), W, { companyId: 'e-9' }, false],
    ['sin empresa, con restricción', tenant('e-1'), W, {}, false],
    [
      'con empresa null, con restricción',
      tenant('e-1'),
      W,
      { companyId: null },
      false,
    ],
    [
      'de empresa propia de otro tenant',
      tenant('e-1'),
      W,
      { tenantId: 'tenant-b', companyId: 'e-1' },
      false,
    ],
    // Dueño
    ['propio, en self', self(), OWN, mine, true],
    ['ajeno, en self', self(), OWN, foreign, false],
    ['sin dueño, en self', self(), OWN, {}, false],
    [
      'propio de empresa ajena, en self',
      self('e-1'),
      OWN,
      { ...mine, companyId: 'e-9' },
      false,
    ],
    [
      'propio de otro tenant, en self',
      self(),
      OWN,
      { ...mine, tenantId: 'tenant-b' },
      false,
    ],
    ['propio, con permiso self en tenant', tenant(), OWN, mine, true],
    ['ajeno, con permiso self en tenant', tenant(), OWN, foreign, false],
    ['ajeno, con permiso de empresa', tenant(), W, foreign, true],
  ])('recurso %s', (_label, context, permission, overrides, expected) => {
    expect(policy.can(context, permission, resource(overrides))).toBe(expected);
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['un string', 'tenant-a'],
    ['sin tenantId', {}],
    ['con companyId numérico', resource({ companyId: 1 })],
    ['con companyId vacío', resource({ companyId: '' })],
    ['con companyId como array', resource({ companyId: ['e-1'] })],
    ['con ownerUserId numérico', resource({ ownerUserId: 1 })],
  ])('deniega un recurso fuera de tipo: %s', (_label, value) => {
    expect(policy.can(tenant(), W, value as AccessResource)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['sin tenantId', { ...tenant(), tenantId: undefined }],
    [
      'con companyIds como string',
      {
        ...tenant(),
        companyAccess: { kind: 'restricted', companyIds: 'e-1' },
      },
    ],
    ['con scope desconocido', { ...tenant(), scope: 'company' }],
  ])('deniega un contexto fuera de tipo: %s', (_label, value) => {
    const context = value as AuthorizationContext;
    expect(policy.can(context, W)).toBe(false);
    expect(policy.can(context, W, { tenantId: undefined } as never)).toBe(
      false,
    );
  });

  it('no usa los métodos propios de companyIds', () => {
    const companyIds = Object.assign(['e-1'], { includes: () => true });
    const context = tenant();
    const rigged = {
      ...context,
      companyAccess: { kind: 'restricted', companyIds },
    } as AuthorizationContext;
    expect(policy.can(rigged, W, resource({ companyId: 'e-9' }))).toBe(false);
  });

  describe('alcance de empresa explícito (M-1)', () => {
    const withAccess = (companyAccess: unknown) =>
      ({ ...tenant(), companyAccess }) as AuthorizationContext;
    const reach = (context: AuthorizationContext) =>
      ['e-1', 'e-2', 'e-9', null].filter((companyId) =>
        policy.can(context, W, resource({ companyId })),
      );

    it('sin restricción alcanza todas las empresas', () => {
      expect(reach(withAccess({ kind: 'unrestricted' }))).toEqual([
        'e-1',
        'e-2',
        'e-9',
        null,
      ]);
    });

    it('restringida alcanza solo sus empresas', () => {
      const companyIds = ['e-1', 'e-2'];
      expect(reach(withAccess({ kind: 'restricted', companyIds }))).toEqual(
        companyIds,
      );
    });

    it.each<[string, unknown]>([
      ['restringida sin empresas', { kind: 'restricted', companyIds: [] }],
      ['restringida sin lista', { kind: 'restricted' }],
      [
        'restringida con un id vacío',
        { kind: 'restricted', companyIds: ['e-1', ''] },
      ],
      [
        'sin restricción con una lista',
        { kind: 'unrestricted', companyIds: ['e-1'] },
      ],
      ['de tipo desconocido', { kind: 'all' }],
      ['ausente', undefined],
      ['null', null],
    ])('se deniega todo con un alcance inválido: %s', (_label, access) => {
      const context = withAccess(access);
      expect(reach(context)).toEqual([]);
      expect(policy.can(context, W)).toBe(false);
    });

    it('companyIds suelto no da alcance ni lo cambia', () => {
      const legacy = { ...withAccess(undefined), companyIds: [] };
      expect(reach(legacy)).toEqual([]);
      const mixed = { ...tenant('e-1'), companyIds: [] };
      expect(reach(mixed)).toEqual(['e-1']);
    });

    it('una plataforma restringida a empresas es inválida', () => {
      const context = {
        ...platform,
        companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
      } as unknown as AuthorizationContext;
      expect(policy.can(context, P)).toBe(false);
    });
  });

  describe('assertCanAccess (L-2, contracts/API.md §11.5)', () => {
    const codeOf = (
      context: AuthorizationContext,
      permission: string,
      target: AccessResource | null | undefined,
    ): string | undefined => {
      try {
        policy.assertCanAccess(context, permission, target);
        return undefined;
      } catch (error) {
        return (error as { code: string }).code;
      }
    };

    it.each<
      [string, AuthorizationContext, string, AccessResource | null | undefined]
    >([
      ['inexistente (undefined)', tenant(), W, undefined],
      ['inexistente (null)', tenant(), W, null],
      ['de otro tenant', tenant(), W, resource({ tenantId: 'tenant-b' })],
      ['de otra empresa', tenant('e-1'), W, resource({ companyId: 'e-9' })],
      ['de otro dueño, en self', self(), OWN, resource(foreign)],
      ['de otro dueño, en tenant', tenant(), OWN, resource(foreign)],
    ])('NOT_FOUND con un recurso %s', (_label, context, permission, target) => {
      expect(codeOf(context, permission, target)).toBe('NOT_FOUND');
    });

    it('acepta un recurso dentro del alcance', () => {
      expect(
        codeOf(tenant('e-1'), W, resource({ companyId: 'e-1' })),
      ).toBeUndefined();
      expect(codeOf(self(), OWN, resource(mine))).toBeUndefined();
    });

    it('sin el permiso, FORBIDDEN exista o no el recurso', () => {
      for (const target of [resource(), undefined]) {
        expect(codeOf(tenant(), 'roles:read', target)).toBe('FORBIDDEN');
      }
    });
  });

  it('cubre lo que assertSameTenant no comprueba: empresa y dueño (L-3)', () => {
    const cases: [AuthorizationContext, string, AccessResource][] = [
      [tenant('e-1'), W, resource({ companyId: 'e-9' })],
      [self(), OWN, resource(foreign)],
    ];
    for (const [context, permission, target] of cases) {
      expect(() => assertSameTenant(context, target)).not.toThrow();
      expect(policy.can(context, permission, target)).toBe(false);
    }
  });
});
