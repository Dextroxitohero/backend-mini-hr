import {
  PermissionCatalog,
  PermissionCatalogError,
  RBAC_PERMISSIONS,
  createPermissionCatalog,
  isMedicalResource,
} from './index';
import type { PermissionDefinition, PermissionScope } from './index';

const define = (
  key: string,
  scope: PermissionScope = 'tenant',
  description = 'Permiso sintético',
): PermissionDefinition => ({ key, scope, description });

describe('Catálogo de permisos (BE-05-002)', () => {
  const catalog = createPermissionCatalog();

  describe('permisos iniciales', () => {
    it('contiene exactamente los de 05-rbac, ordenados por clave', () => {
      expect(catalog.list().map((p) => [p.key, p.scope])).toEqual([
        ['audit:read', 'tenant'],
        ['permissions:read', 'tenant'],
        ['platform-permissions:read', 'platform'],
        ['platform-roles:read', 'platform'],
        ['role-assignments:create', 'tenant'],
        ['role-assignments:delete', 'tenant'],
        ['role-assignments:read', 'tenant'],
        ['roles:create', 'tenant'],
        ['roles:delete', 'tenant'],
        ['roles:read', 'tenant'],
        ['roles:update', 'tenant'],
      ]);
    });

    it('las claves son únicas y cumplen el formato, con descripción', () => {
      const keys = RBAC_PERMISSIONS.map((p) => p.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const permission of catalog.list()) {
        expect(permission.key).toMatch(/^[a-z]+(-[a-z]+)*:[a-z]+$/);
        expect(permission.key).toBe(
          `${permission.resource}:${permission.action}`,
        );
        expect(permission.description).not.toBe('');
      }
    });

    it('plataforma y tenant no comparten claves ni recursos', () => {
      const platform = catalog.list(['platform']);
      const tenant = catalog.list(['tenant', 'company', 'self']);
      expect(platform.length + tenant.length).toBe(catalog.list().length);
      const tenantKeys = new Set(tenant.map((p) => p.key));
      const tenantResources = new Set(tenant.map((p) => p.resource));
      for (const permission of platform) {
        expect(tenantKeys.has(permission.key)).toBe(false);
        expect(tenantResources.has(permission.resource)).toBe(false);
      }
    });

    it('ningún permiso de plataforma apunta a expedientes médicos', () => {
      expect(
        catalog.list(['platform']).filter((p) => isMedicalResource(p.resource)),
      ).toEqual([]);
    });
  });

  it.each([
    'roles:destroy',
    'platform-roles:create',
    'platform-roles:update',
    'constructor',
    '',
  ])('un permiso inexistente no está en el catálogo: "%s"', (key) => {
    expect(catalog.has(key)).toBe(false);
    expect(catalog.get(key)).toBeUndefined();
  });

  it('un permiso del catálogo no se puede modificar', () => {
    expect(Object.isFrozen(catalog.get('roles:read'))).toBe(true);
  });

  describe('registro de otros módulos', () => {
    it('añade sus permisos a los de 05-rbac', () => {
      const extended = createPermissionCatalog([
        [define('widgets:read', 'company'), define('widgets:update', 'self')],
        [define('platform-widgets:read', 'platform')],
      ]);
      expect(extended.get('widgets:read')).toEqual({
        key: 'widgets:read',
        resource: 'widgets',
        action: 'read',
        scope: 'company',
        description: 'Permiso sintético',
      });
      expect(extended.has('roles:read')).toBe(true);
      expect(extended.list()).toHaveLength(RBAC_PERMISSIONS.length + 3);
    });

    it('rechaza una clave duplicada dentro de un módulo o entre módulos', () => {
      const duplicated = /"widgets:read": clave duplicada/;
      expect(() =>
        createPermissionCatalog([
          [define('widgets:read'), define('widgets:read', 'company')],
        ]),
      ).toThrow(duplicated);
      expect(() =>
        createPermissionCatalog([
          [define('widgets:read')],
          [define('widgets:read')],
        ]),
      ).toThrow(duplicated);
      expect(() => createPermissionCatalog([[define('roles:read')]])).toThrow(
        PermissionCatalogError,
      );
    });

    it.each([
      '',
      'widgets',
      'widgets:',
      ':read',
      'widgets:read:all',
      'widgets.read',
      'Widgets:read',
      'widgets:Read',
      'widget_items:read',
      'widget--items:read',
      '-widgets:read',
      'widgets-:read',
      'widgets:*',
      ' widgets:read',
      'widgets:read\n',
    ])('rechaza el formato inválido %j', (key) => {
      expect(() => new PermissionCatalog([define(key)])).toThrow(/el formato/);
    });

    it.each<PermissionScope>(['tenant', 'company', 'self'])(
      'rechaza un recurso platform-* con scope %s',
      (scope) => {
        expect(
          () => new PermissionCatalog([define('platform-widgets:read', scope)]),
        ).toThrow(/exige scope "platform"/);
      },
    );

    it('rechaza un recurso sin prefijo con scope platform', () => {
      expect(
        () => new PermissionCatalog([define('widgets:read', 'platform')]),
      ).toThrow(/exige un recurso "platform-\*"/);
    });

    it('rechaza un scope desconocido y una descripción vacía', () => {
      expect(
        () =>
          new PermissionCatalog([
            define('widgets:read', 'global' as PermissionScope),
          ]),
      ).toThrow(/scope desconocido/);
      expect(
        () => new PermissionCatalog([define('widgets:read', 'tenant', '  ')]),
      ).toThrow(/falta la descripción/);
    });

    it.each([
      'platform-medical-records:read',
      'platform-tenant-medical-records:read',
      'platform-health-records:read',
      'platform-incapacidades:read',
    ])('regla 3: rechaza el permiso de plataforma médico %s', (key) => {
      expect(() => new PermissionCatalog([define(key, 'platform')])).toThrow(
        /expedientes médicos/,
      );
    });

    it('la regla 3 no bloquea recursos médicos de tenant ni nombres parecidos', () => {
      const permissions = [
        define('medical-records:read', 'company'),
        define('platform-health-checks:read', 'platform'),
      ];
      expect(new PermissionCatalog(permissions).list()).toHaveLength(2);
    });
  });
});
