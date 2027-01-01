import {
  MEDICAL_RESOURCE_NAMES,
  MEDICAL_RESOURCE_TERMS,
  PERMISSION_SCOPES,
  PLATFORM_RESOURCES,
  PermissionCatalog,
  PermissionCatalogError,
  RBAC_PERMISSIONS,
  createPermissionCatalog,
  isMedicalResource,
} from './index';
import type { PermissionDefinition, PermissionScope } from './index';
import { platformResourceRejection } from './platform-resources';

const define = (
  key: string,
  scope: PermissionScope = 'tenant',
  description = 'Permiso sintético',
): PermissionDefinition => ({ key, scope, description });

describe('Catálogo de permisos (BE-05-002)', () => {
  const catalog = createPermissionCatalog();

  describe('permisos iniciales', () => {
    it('contiene exactamente los de 05-rbac, ordenados por clave', () => {
      expect(
        catalog.list(PERMISSION_SCOPES).map((p) => [p.key, p.scope]),
      ).toEqual([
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
      for (const permission of catalog.list(PERMISSION_SCOPES)) {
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
      expect(platform.length + tenant.length).toBe(
        catalog.list(PERMISSION_SCOPES).length,
      );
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
        [define('platform-roles:audit', 'platform')],
      ]);
      expect(extended.get('widgets:read')).toEqual({
        key: 'widgets:read',
        resource: 'widgets',
        action: 'read',
        scope: 'company',
        description: 'Permiso sintético',
      });
      expect(extended.has('roles:read')).toBe(true);
      expect(extended.list(PERMISSION_SCOPES)).toHaveLength(
        RBAC_PERMISSIONS.length + 3,
      );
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
      [['widgets:read']],
      [new String('widgets:read')],
      [undefined],
      [null],
      [1],
    ])('rechaza una clave que no es string: %j', (key) => {
      expect(
        () => new PermissionCatalog([define(key as unknown as string)]),
      ).toThrow(PermissionCatalogError);
    });

    it('rechaza una descripción que no es string', () => {
      const description = ['texto'] as unknown as string;
      expect(
        () =>
          new PermissionCatalog([
            define('widgets:read', 'tenant', description),
          ]),
      ).toThrow(/falta la descripción/);
    });
  });

  it.each([[undefined], [null], ['platform'], [[]]])(
    'list(%j) devuelve vacío, nunca todos los ámbitos',
    (scopes) => {
      expect(catalog.list(scopes as unknown as PermissionScope[])).toEqual([]);
    },
  );

  describe('recursos de plataforma (regla 3)', () => {
    it('la lista cerrada es exactamente la revisada, inmutable y no médica', () => {
      expect(PLATFORM_RESOURCES).toEqual([
        'platform-roles',
        'platform-permissions',
        'platform-audit',
      ]);
      expect(Object.isFrozen(PLATFORM_RESOURCES)).toBe(true);
      expect(PLATFORM_RESOURCES.filter(isMedicalResource)).toEqual([]);
    });

    it.each(['widgets', 'health-checks', 'role', 'tenant-roles'])(
      'platform-%s no es médico, pero falla por no estar en la lista',
      (name) => {
        expect(isMedicalResource(`platform-${name}`)).toBe(false);
        expect(
          () =>
            new PermissionCatalog([
              define(`platform-${name}:read`, 'platform'),
            ]),
        ).toThrow(/PLATFORM_RESOURCES.*regla 3 \(ADR-008 y spec 05-rbac\)/);
      },
    );

    it.each([
      // Lista de la tarea; incluye todos los nombres de la sonda de QA.
      'salud',
      'perfiles-salud',
      'examenes-salud',
      'expedientes',
      'expedientes-medicos',
      'pacientes',
      'diagnosticos',
      'health',
      'health-profiles',
      'health-exams',
      'health-records',
      'employee-health',
      'medical-records',
      'medicalrecords',
      // Singular, sin guiones y dentro de otro nombre.
      'perfil-salud',
      'examen-salud',
      'expediente-medico',
      'paciente',
      'diagnostico',
      'health-profile',
      'medical-record',
      'medicalrecord',
      'perfilessalud',
      'healthexams',
      'employeehealth',
      'tenant-medical-records',
      'tenant-medicalrecords',
      'tenant-health-profiles',
      // Ya reservados antes de esta lista.
      'patients',
      'diagnoses',
      'disabilities',
      'incapacities',
      'incapacidades',
      'clinical-notes',
    ])('platform-%s es médico: falla aunque esté en la lista', (name) => {
      const resource = `platform-${name}`;
      expect(
        () => new PermissionCatalog([define(`${resource}:read`, 'platform')]),
      ).toThrow(/expedientes médicos/);
      expect(platformResourceRejection(resource, [resource])).toMatch(
        /expedientes médicos/,
      );
      expect(isMedicalResource(name.toUpperCase())).toBe(true);
    });

    it('todo término reservado se reconoce a sí mismo', () => {
      const reserved = [...MEDICAL_RESOURCE_TERMS, ...MEDICAL_RESOURCE_NAMES];
      expect(reserved.filter((term) => !isMedicalResource(term))).toEqual([]);
    });

    it('un recurso técnico pasa si se añade a la lista', () => {
      const resource = 'platform-health-checks';
      expect(platformResourceRejection(resource, [resource])).toBeUndefined();
    });

    it('no bloquea recursos médicos de tenant', () => {
      const medical = define('medical-records:read', 'company');
      expect(new PermissionCatalog([medical]).has(medical.key)).toBe(true);
    });
  });
});
