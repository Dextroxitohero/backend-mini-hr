import { ERROR_CATALOG, REQUEST_ID_HEADER } from '@app/common';
import type { ComponentsObject } from '@nestjs/swagger';

/**
 * Componentes transversales del contrato v1 (contracts/API.md §4-§6). Los
 * controllers de dominio los referencian con `$ref` en lugar de redefinirlos.
 */
export const OPENAPI_REFS = {
  errorEnvelope: '#/components/schemas/ErrorEnvelope',
  errorCode: '#/components/schemas/ErrorCode',
  errorDetail: '#/components/schemas/ErrorDetail',
  pageInfo: '#/components/schemas/PageInfo',
  cursorPage: '#/components/schemas/CursorPage',
  requestIdParameter: '#/components/parameters/XRequestId',
  limitParameter: '#/components/parameters/PageLimit',
  cursorParameter: '#/components/parameters/PageCursor',
  requestIdHeader: '#/components/headers/XRequestId',
  retryAfterHeader: '#/components/headers/RetryAfter',
  errorResponse: '#/components/responses/Error',
} as const;

/** Mismo formato que acepta `isValidRequestId` (libs/common). */
const REQUEST_ID_PATTERN = '^[A-Za-z0-9._-]{1,128}$';

/** Códigos base del envelope, en el orden del catálogo de libs/common. */
export const BASE_ERROR_CODES = Object.keys(ERROR_CATALOG);

export function buildOpenApiComponents(): ComponentsObject {
  return {
    schemas: {
      ErrorCode: {
        type: 'string',
        enum: [...BASE_ERROR_CODES],
        description:
          'Código estable y máquina-legible (UPPER_SNAKE_CASE). La lista crece con cambios compatibles (códigos de módulo registrados en el contrato); el cliente debe tratar un código desconocido según el estado HTTP y nunca decidir con `message`.',
      },
      ErrorDetail: {
        type: 'object',
        description:
          'Detalle estructurado del error, p. ej. `{ field, issue }` por campo inválido.',
        properties: {
          field: { type: 'string', example: 'email' },
          issue: { type: 'string', example: 'invalid_format' },
        },
        additionalProperties: true,
      },
      ErrorEnvelope: {
        type: 'object',
        description: 'Cuerpo de toda respuesta 4xx/5xx (contracts/API.md §5).',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message', 'requestId'],
            properties: {
              code: { $ref: OPENAPI_REFS.errorCode },
              message: {
                type: 'string',
                description:
                  'Texto legible y seguro para mostrar; sin trazas ni datos internos.',
                example: 'La solicitud contiene campos inválidos.',
              },
              details: {
                type: 'array',
                description: 'Omitido o vacío si no aplica.',
                items: { $ref: OPENAPI_REFS.errorDetail },
              },
              requestId: {
                type: 'string',
                description: `Igual a la cabecera \`${REQUEST_ID_HEADER}\` de la respuesta.`,
                pattern: REQUEST_ID_PATTERN,
                example: '8c1f0f2e-4b7a-4a51-9a3e-2d6f1c9e7b10',
              },
            },
          },
        },
      },
      PageInfo: {
        type: 'object',
        description:
          'Metadatos de paginación por cursor (contracts/API.md §6). Sin totales por defecto.',
        required: ['limit', 'nextCursor', 'hasMore'],
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 100, example: 20 },
          nextCursor: {
            type: 'string',
            nullable: true,
            description:
              'Cursor opaco de la página siguiente; `null` cuando `hasMore` es `false`. El cliente no lo decodifica ni lo construye.',
          },
          hasMore: { type: 'boolean' },
        },
      },
      CursorPage: {
        type: 'object',
        description:
          'Forma de toda respuesta de lista. Cada endpoint concreta el tipo de `items` (allOf + items).',
        required: ['items', 'page'],
        properties: {
          items: { type: 'array', items: {} },
          page: { $ref: OPENAPI_REFS.pageInfo },
        },
      },
    },
    parameters: {
      XRequestId: {
        name: REQUEST_ID_HEADER,
        in: 'header',
        required: false,
        description:
          'Correlation ID opcional (UUID recomendado). Si falta o es inválido, el Gateway genera uno nuevo. No es secreto ni token de idempotencia.',
        schema: { type: 'string', pattern: REQUEST_ID_PATTERN, maxLength: 128 },
      },
      PageLimit: {
        name: 'limit',
        in: 'query',
        required: false,
        description:
          'Tamaño de página. Fuera de rango → 400 VALIDATION_FAILED.',
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
      PageCursor: {
        name: 'cursor',
        in: 'query',
        required: false,
        description: 'Cursor opaco devuelto en `page.nextCursor`.',
        schema: { type: 'string' },
      },
    },
    headers: {
      XRequestId: {
        description:
          'Correlation ID de la petición; presente en todas las respuestas, incluidas las de error.',
        required: true,
        schema: { type: 'string', pattern: REQUEST_ID_PATTERN },
      },
      RetryAfter: {
        description: 'Segundos a esperar antes de reintentar (429/503).',
        required: false,
        schema: { type: 'integer', minimum: 0 },
      },
    },
    responses: {
      Error: {
        description: 'Error con el envelope normalizado.',
        headers: {
          [REQUEST_ID_HEADER]: { $ref: OPENAPI_REFS.requestIdHeader },
          'Retry-After': { $ref: OPENAPI_REFS.retryAfterHeader },
        },
        content: {
          'application/json': {
            schema: { $ref: OPENAPI_REFS.errorEnvelope },
          },
        },
      },
    },
  };
}
