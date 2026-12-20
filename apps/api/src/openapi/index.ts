// OpenAPI y versionado del contrato REST (BE-01-005).
export {
  API_V1_CONTRACT_VERSION,
  API_V1_PREFIX,
  OPENAPI_JSON_PATH,
  UNVERSIONED_ROUTES,
  applyApiVersioning,
  isUnversionedRoute,
} from './api-version';
export {
  BASE_ERROR_CODES,
  OPENAPI_REFS,
  buildOpenApiComponents,
} from './openapi-components';
export { buildOpenApiDocument, finalizeDocument } from './openapi-document';
export { isOpenApiExposed, setupOpenApi } from './setup-openapi';
