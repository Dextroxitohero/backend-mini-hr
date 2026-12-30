import { PERMISSION_SCOPES, PLATFORM_RESOURCE_PREFIX } from './permission';
import type {
  Permission,
  PermissionDefinition,
  PermissionScope,
} from './permission';
import { RBAC_PERMISSIONS } from './rbac-permissions';
import { isMedicalResource } from './sensitive-resources';

/** `<recurso en kebab-case>:<acción en minúsculas>`. */
const PERMISSION_KEY_FORMAT = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*):([a-z]+)$/;

/** Definición de permiso inválida: error de programación que impide arrancar. */
export class PermissionCatalogError extends Error {
  constructor(key: string, reason: string) {
    super(`Permiso inválido ${JSON.stringify(key)}: ${reason}`);
    this.name = 'PermissionCatalogError';
  }
}

/**
 * Catálogo central e inmutable de permisos (ADR-008). Se construye una vez al
 * arrancar; si una definición incumple las reglas, el constructor lanza.
 */
export class PermissionCatalog {
  private readonly byKey: ReadonlyMap<string, Permission>;

  constructor(definitions: Iterable<PermissionDefinition>) {
    const byKey = new Map<string, Permission>();
    for (const definition of definitions) {
      const permission = toPermission(definition);
      if (byKey.has(permission.key)) {
        throw new PermissionCatalogError(permission.key, 'clave duplicada');
      }
      byKey.set(permission.key, permission);
    }
    this.byKey = byKey;
  }

  has(key: string): boolean {
    return this.byKey.has(key);
  }

  get(key: string): Permission | undefined {
    return this.byKey.get(key);
  }

  /** Permisos de los ámbitos indicados, ordenados por `key`. */
  list(scopes: readonly PermissionScope[] = PERMISSION_SCOPES): Permission[] {
    return [...this.byKey.values()]
      .filter((permission) => scopes.includes(permission.scope))
      .sort((a, b) => (a.key < b.key ? -1 : 1));
  }
}

/**
 * Catálogo con los permisos de 05-rbac más las listas que exporta cada módulo:
 * `createPermissionCatalog([EMPLOYEES_PERMISSIONS, ...])`.
 */
export function createPermissionCatalog(
  moduleLists: readonly (readonly PermissionDefinition[])[] = [],
): PermissionCatalog {
  return new PermissionCatalog([RBAC_PERMISSIONS, ...moduleLists].flat());
}

function toPermission(definition: PermissionDefinition): Permission {
  const { key, scope, description } = definition;
  const match = PERMISSION_KEY_FORMAT.exec(key);
  if (!match) {
    throw new PermissionCatalogError(
      key,
      'el formato es "<recurso-en-kebab-case>:<acción en minúsculas>"',
    );
  }
  const [, resource, action] = match;
  if (!PERMISSION_SCOPES.includes(scope)) {
    throw new PermissionCatalogError(key, `scope desconocido "${scope}"`);
  }
  if (description.trim() === '') {
    throw new PermissionCatalogError(key, 'falta la descripción');
  }
  // Prefijo ⇔ ámbito: hace disjuntos los conjuntos de plataforma y de tenant.
  const hasPlatformPrefix = resource.startsWith(PLATFORM_RESOURCE_PREFIX);
  if (hasPlatformPrefix && scope !== 'platform') {
    throw new PermissionCatalogError(
      key,
      `un recurso "${PLATFORM_RESOURCE_PREFIX}*" exige scope "platform"`,
    );
  }
  if (!hasPlatformPrefix && scope === 'platform') {
    throw new PermissionCatalogError(
      key,
      `scope "platform" exige un recurso "${PLATFORM_RESOURCE_PREFIX}*"`,
    );
  }
  if (scope === 'platform' && isMedicalResource(resource)) {
    throw new PermissionCatalogError(
      key,
      'la plataforma no accede a expedientes médicos (05-rbac, regla 3)',
    );
  }
  return Object.freeze({ key, resource, action, scope, description });
}
