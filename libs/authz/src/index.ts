// Autorización: catálogo de permisos y contexto (05-rbac, ADR-008).
export {
  AUTHORIZATION_CONTEXT_PROVIDER,
  NoSessionAuthorizationContextProvider,
} from './authorization-context';
export type {
  AuthorizationContext,
  AuthorizationContextProvider,
} from './authorization-context';
export { AuthzModule } from './authz.module';
export type { AuthzModuleOptions } from './authz.module';
export { PERMISSION_SCOPES, PLATFORM_RESOURCE_PREFIX } from './permission';
export type {
  Permission,
  PermissionDefinition,
  PermissionScope,
} from './permission';
export {
  PermissionCatalog,
  PermissionCatalogError,
  createPermissionCatalog,
} from './permission-catalog';
export { PLATFORM_RESOURCES } from './platform-resources';
export { RBAC_PERMISSIONS } from './rbac-permissions';
export {
  MEDICAL_RESOURCE_NAMES,
  MEDICAL_RESOURCE_TERMS,
  isMedicalResource,
} from './sensitive-resources';
