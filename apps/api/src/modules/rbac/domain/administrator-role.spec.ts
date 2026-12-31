import { RBAC_PERMISSIONS } from '@app/authz';
import { isAdministratorRole } from './administrator-role';

const REQUIRED = [
  'roles:update',
  'role-assignments:create',
  'role-assignments:delete',
];
const ADMIN = {
  scope: 'tenant',
  type: 'system',
  active: true,
  permissionKeys: REQUIRED,
} as const;

describe('isAdministratorRole (contracts/API.md §11.5)', () => {
  it('un rol de tenant, de sistema, activo y con los tres permisos lo es', () => {
    expect(isAdministratorRole(ADMIN)).toBe(true);
    const more = { ...ADMIN, permissionKeys: ['audit:read', ...REQUIRED] };
    expect(isAdministratorRole(more)).toBe(true);
  });

  it.each<[string, object]>([
    ['custom', { type: 'custom' }],
    ['inactivo', { active: false }],
    ['sin active', { active: undefined }],
    ['de plataforma', { scope: 'platform' }],
    ['sin permisos', { permissionKeys: [] }],
    ['con permisos fuera de tipo', { permissionKeys: REQUIRED.join() }],
    ...REQUIRED.map((missing): [string, object] => [
      `sin ${missing}`,
      { permissionKeys: REQUIRED.filter((key) => key !== missing) },
    ]),
  ])('un rol %s no lo es', (_label, overrides) => {
    expect(isAdministratorRole({ ...ADMIN, ...overrides })).toBe(false);
  });

  it('los permisos que exige existen en el catálogo', () => {
    const keys = RBAC_PERMISSIONS.map(({ key }) => key);
    expect(keys).toEqual(expect.arrayContaining(REQUIRED));
  });
});
