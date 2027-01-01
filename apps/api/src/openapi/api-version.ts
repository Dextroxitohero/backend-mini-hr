import type { INestApplication } from '@nestjs/common';

/**
 * Versionado de la API REST (contracts/API.md §2): versión en la ruta, no en
 * cabecera. Una versión mayor nueva (`/api/v2`) solo se crea para cambios
 * incompatibles; añadirla es un cambio local a este archivo.
 */
export const API_V1_PREFIX = '/api/v1';

/**
 * Versión del contrato v1 publicada en `info.version` del OpenAPI. Mayor fija
 * en 1; menor sube con cambios compatibles (endpoints, campos opcionales,
 * códigos de error nuevos). No es la versión del paquete ni de dependencias.
 */
export const API_V1_CONTRACT_VERSION = '1.1.0';

/**
 * Rutas sin versión ni prefijo: las operativas (contracts/API.md §2 y §8) y el
 * webhook de correo, cuyo formato versiona el proveedor (§9). Cada webhook se
 * añade con su ruta completa. Son rutas de controller sin barra inicial, como las
 * espera `setGlobalPrefix`.
 */
export const UNVERSIONED_ROUTES = [
  'health',
  'ready',
  'webhooks/email-provider',
] as const;

/** Ruta pública del documento OpenAPI (contracts/API.md §9, reservada). */
export const OPENAPI_JSON_PATH = `${API_V1_PREFIX}/openapi.json`;

/** `true` si la ruta (sin prefijo) no lleva versión ni sale en el OpenAPI. */
export function isUnversionedRoute(path: string): boolean {
  const normalized = path.replace(/^\/+|\/+$/g, '');
  return (UNVERSIONED_ROUTES as readonly string[]).includes(normalized);
}

/**
 * Aplica `/api/v1` a todas las rutas de negocio de la API interna y deja
 * `UNVERSIONED_ROUTES` fuera del prefijo. Llamar antes de `app.init()`.
 */
export function applyApiVersioning(app: INestApplication): void {
  app.setGlobalPrefix(API_V1_PREFIX, {
    exclude: [...UNVERSIONED_ROUTES],
  });
}
