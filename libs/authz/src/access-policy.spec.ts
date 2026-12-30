import {
  AccessPolicy,
  assertSameTenant,
  createPermissionCatalog,
} from './index';
import type { AccessResource, AuthorizationContext } from './index';

const policy = new AccessPolicy(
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

const tenant = (...companyIds: string[]): AuthorizationContext => ({
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyIds,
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
    ['con companyIds como string', { ...tenant(), companyIds: 'e-1' }],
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
    const context = { ...tenant(), companyIds };
    expect(policy.can(context, W, resource({ companyId: 'e-9' }))).toBe(false);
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
