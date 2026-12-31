import {
  CONTEXT_SCOPES,
  assertSameTenant,
  createPermissionCatalog,
  hasPermissions,
  isAuthorizationContext,
  permissionScopesIn,
} from './index';
import type { AuthorizationContext, ContextScope } from './index';

const catalog = createPermissionCatalog([
  [
    { key: 'widgets:read', scope: 'company', description: 'Sintético' },
    { key: 'own-widgets:read', scope: 'self', description: 'Sintético' },
  ],
]);

const contextOf = (
  scope: ContextScope,
  permissions: string[] = [],
): AuthorizationContext => {
  const base = {
    userId: 'usuario-a',
    companyAccess: { kind: 'unrestricted' as const },
    roles: [],
    permissions,
  };
  return scope === 'platform'
    ? { ...base, scope, tenantId: null }
    : { ...base, scope, tenantId: 'tenant-a' };
};

/** `[<hueco>, key]`: `every` y `some` se saltan el hueco. */
const withHole = (key: string): string[] => {
  const list = new Array<string>(2);
  list[1] = key;
  return list;
};

const MALFORMED: [string, unknown][] = [
  ['undefined', undefined],
  ['null', null],
  ['string', 'tenant'],
  ['array', []],
  ['scope desconocido', { scope: 'global' }],
  ['scope heredado', { scope: 'constructor' }],
  ['scope como array', { scope: ['tenant'] }],
  ['userId vacío', { userId: '' }],
  ['userId ausente', { userId: undefined }],
  ['tenant sin tenantId', { tenantId: null }],
  ['tenantId vacío', { tenantId: '' }],
  ['plataforma con tenantId', { scope: 'platform' }],
  ['companyAccess ausente', { companyAccess: undefined }],
  [
    'companyIds con un número',
    { companyAccess: { kind: 'restricted', companyIds: [1] } },
  ],
  [
    'restringido sin empresas (M-1)',
    { companyAccess: { kind: 'restricted', companyIds: [] } },
  ],
  ['roles ausente', { roles: undefined }],
  ['roles con null', { roles: [null] }],
  ['rol sin nombre', { roles: [{ id: 'rol-a', type: 'custom' }] }],
  [
    'rol de tipo desconocido',
    { roles: [{ id: 'rol-a', name: 'Rol', type: 'otro' }] },
  ],
  ['permissions ausente', { permissions: undefined }],
  ['permissions como string', { permissions: 'roles:read' }],
  ['permissions como Set', { permissions: new Set(['roles:read']) }],
  ['permissions con undefined', { permissions: [undefined, 'roles:read'] }],
  ['permissions con un hueco (N-3)', { permissions: withHole('roles:read') }],
].map(([label, value]) => [
  label as string,
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { ...contextOf('tenant', ['roles:read']), ...value }
    : value,
]);

describe('hasPermissions (BE-05-003)', () => {
  it.each<[ContextScope, string, boolean]>([
    ['platform', 'platform-roles:read', true],
    ['platform', 'roles:read', false],
    ['platform', 'widgets:read', false],
    ['platform', 'own-widgets:read', false],
    ['tenant', 'platform-roles:read', false],
    ['tenant', 'roles:read', true],
    ['tenant', 'widgets:read', true],
    ['tenant', 'own-widgets:read', true],
    ['self', 'platform-roles:read', false],
    ['self', 'roles:read', false],
    ['self', 'widgets:read', false],
    ['self', 'own-widgets:read', true],
  ])('contexto %s que declara %s: %s', (scope, key, expected) => {
    expect(hasPermissions(contextOf(scope, [key]), [key], catalog)).toBe(
      expected,
    );
  });

  it('exige todos los permisos requeridos', () => {
    const required = ['roles:read', 'audit:read'];
    const check = (permissions: string[]) =>
      hasPermissions(contextOf('tenant', permissions), required, catalog);
    expect(check(['audit:read', 'roles:read', 'roles:create'])).toBe(true);
    expect(check(['roles:read'])).toBe(false);
    expect(check(['audit:read'])).toBe(false);
    expect(check([])).toBe(false);
  });

  it.each<[string, unknown]>([
    ['vacía', []],
    ['ausente', undefined],
    ['con un hueco', withHole('roles:read')],
    ['con un permiso fuera del catálogo', ['roles:destroy']],
  ])('deniega con una lista de requeridos %s', (_label, required) => {
    const context = contextOf('tenant', ['roles:read', 'roles:destroy']);
    expect(hasPermissions(context, required as string[], catalog)).toBe(false);
  });

  it.each(MALFORMED)('deniega un contexto fuera de tipo: %s', (_l, context) => {
    expect(isAuthorizationContext(context)).toBe(false);
    expect(hasPermissions(context, ['roles:read'], catalog)).toBe(false);
  });

  it('no usa los métodos ni el iterador propios de los arrays (L-4)', () => {
    const rigged = (...items: string[]): string[] =>
      Object.assign(items, {
        includes: () => true,
        every: () => true,
        some: () => true,
        [Symbol.iterator]: () => ['roles:read'].values(),
      });
    const check = (permissions: string[], required: string[]) =>
      hasPermissions(contextOf('tenant', permissions), required, catalog);

    expect(check(rigged(), ['roles:read'])).toBe(false);
    expect(check(rigged('audit:read'), ['roles:read'])).toBe(false);
    expect(check(['roles:read'], rigged('audit:read'))).toBe(false);
    expect(check(rigged('roles:read'), rigged('roles:read'))).toBe(true);
  });

  it('reconoce los tres contextos válidos', () => {
    for (const scope of CONTEXT_SCOPES) {
      expect(isAuthorizationContext(contextOf(scope))).toBe(true);
      expect(permissionScopesIn(scope)).not.toEqual([]);
    }
    expect(permissionScopesIn('global' as ContextScope)).toEqual([]);
  });
});

describe('assertSameTenant (BE-05-003)', () => {
  const notFound = expect.objectContaining({
    code: 'NOT_FOUND',
    status: 404,
  }) as unknown;
  const failure = (context: unknown, resource: unknown): unknown => {
    try {
      assertSameTenant(
        context as AuthorizationContext,
        resource as { tenantId: string },
      );
      return undefined;
    } catch (error) {
      return error;
    }
  };

  it('acepta un recurso del propio ámbito', () => {
    expect(failure(contextOf('tenant'), { tenantId: 'tenant-a' })).toBe(
      undefined,
    );
    expect(failure(contextOf('platform'), { tenantId: null })).toBe(undefined);
  });

  it.each<[string, ContextScope, unknown]>([
    ['de otro tenant', 'tenant', { tenantId: 'tenant-b' }],
    ['de plataforma desde un tenant', 'tenant', { tenantId: null }],
    ['de un tenant desde plataforma', 'platform', { tenantId: 'tenant-a' }],
    ['sin tenantId', 'platform', {}],
    ['inexistente (null)', 'tenant', null],
    ['inexistente (undefined)', 'platform', undefined],
  ])('NOT_FOUND con un recurso %s', (_label, scope, resource) => {
    expect(failure(contextOf(scope), resource)).toEqual(notFound);
  });

  it('NOT_FOUND con un contexto fuera de tipo aunque el tenant coincida', () => {
    const context = { ...contextOf('tenant'), tenantId: undefined };
    expect(failure(context, { tenantId: undefined })).toEqual(notFound);
  });
});
