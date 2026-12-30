// Autorización: catálogo de permisos y contexto (05-rbac, ADR-008).
export { assertSameTenant } from './assert-same-tenant';
export type { TenantOwned } from './assert-same-tenant';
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
export {
  CONTEXT_SCOPES,
  hasPermissions,
  isAuthorizationContext,
  permissionScopesIn,
} from './has-permissions';
export type { ContextScope } from './has-permissions';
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
export { PermissionEvaluator } from './permission-evaluator';
export { CurrentAuthorization, PermissionsGuard } from './permissions.guard';
export { PLATFORM_RESOURCES } from './platform-resources';
export { RBAC_PERMISSIONS } from './rbac-permissions';
export { Public, RequirePermissions, getRouteAccess } from './route-access';
export type { PermissionsByScope, RouteAccess } from './route-access';
export {
  MEDICAL_RESOURCE_NAMES,
  MEDICAL_RESOURCE_TERMS,
  isMedicalResource,
} from './sensitive-resources';
