/** Ámbitos de un permiso (contracts/API.md §11.1, ADR-008). */
export const PERMISSION_SCOPES = [
  'platform',
  'tenant',
  'company',
  'self',
] as const;

export type PermissionScope = (typeof PERMISSION_SCOPES)[number];

/** Prefijo obligatorio y exclusivo de los recursos de plataforma (ADR-008). */
export const PLATFORM_RESOURCE_PREFIX = 'platform-';

/**
 * Lo que declara cada módulo. `key` es `"<recurso>:<acción>"`: recurso en
 * kebab-case plural y acción en minúsculas. El plural es convención de
 * revisión: el catálogo solo puede validar el formato.
 */
export interface PermissionDefinition {
  readonly key: string;
  readonly scope: PermissionScope;
  readonly description: string;
}

/** `Permission` del contrato (contracts/API.md §11.1). */
export interface Permission extends PermissionDefinition {
  readonly resource: string;
  readonly action: string;
}
