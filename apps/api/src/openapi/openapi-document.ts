import { REQUEST_ID_HEADER } from '@app/common';
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type {
  OpenAPIObject,
  OperationObject,
  PathItemObject,
  ResponseObject,
} from '@nestjs/swagger';
import {
  API_V1_CONTRACT_VERSION,
  API_V1_PREFIX,
  isUnversionedRoute,
} from './api-version';
import { OPENAPI_REFS, buildOpenApiComponents } from './openapi-components';

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

/**
 * Genera el OpenAPI 3.x de la API interna a partir de sus controllers.
 *
 * - `servers` usa la URL relativa `/api/v1` (sin hostnames) y los `paths`
 *   van sin el prefijo global; `/health` y `/ready` quedan fuera (contrato
 *   interno, no versionado).
 * - Sin esquemas de seguridad: el mecanismo de auth depende de ADR-004.
 * - Cada operación recibe la cabecera `X-Request-Id` (petición y respuestas)
 *   y una respuesta `default` con el envelope de error.
 * - No incluye versiones de paquetes, secretos ni direcciones internas.
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Mini HR API')
    .setDescription(
      'Contrato REST v1 de Mini HR (contracts/API.md). El cliente habla solo con el Gateway y debe ignorar campos desconocidos.',
    )
    .setVersion(API_V1_CONTRACT_VERSION)
    .addServer(API_V1_PREFIX, 'API v1 a través del Gateway')
    .build();

  const generated = SwaggerModule.createDocument(app, config, {
    ignoreGlobalPrefix: true,
  });
  return finalizeDocument(generated);
}

/** Aplica lo transversal del contrato a un documento generado. */
export function finalizeDocument(document: OpenAPIObject): OpenAPIObject {
  const generatedComponents = document.components ?? {};
  const transversal = buildOpenApiComponents();
  const paths: OpenAPIObject['paths'] = {};
  for (const [path, item] of Object.entries(document.paths)) {
    if (isUnversionedRoute(path)) continue;
    paths[path] = withTransversalOperations(item);
  }

  return {
    ...document,
    paths,
    components: {
      ...generatedComponents,
      schemas: { ...generatedComponents.schemas, ...transversal.schemas },
      parameters: {
        ...generatedComponents.parameters,
        ...transversal.parameters,
      },
      headers: { ...generatedComponents.headers, ...transversal.headers },
      responses: {
        ...generatedComponents.responses,
        ...transversal.responses,
      },
    },
  };
}

function withTransversalOperations(item: PathItemObject): PathItemObject {
  const result: PathItemObject = { ...item };
  for (const method of HTTP_METHODS) {
    const operation = item[method];
    if (operation) result[method] = withTransversal(operation);
  }
  return result;
}

function withTransversal(operation: OperationObject): OperationObject {
  const parameters = [...(operation.parameters ?? [])];
  const hasRequestId = parameters.some(
    (p) =>
      ('$ref' in p && p.$ref === OPENAPI_REFS.requestIdParameter) ||
      ('name' in p && p.name.toLowerCase() === 'x-request-id'),
  );
  if (!hasRequestId) parameters.push({ $ref: OPENAPI_REFS.requestIdParameter });

  const responses: OperationObject['responses'] = {};
  for (const [status, response] of Object.entries(operation.responses)) {
    if (response === undefined) continue;
    if ('$ref' in response) {
      responses[status] = response;
      continue;
    }
    const withHeader: ResponseObject = {
      ...response,
      headers: {
        ...response.headers,
        [REQUEST_ID_HEADER]: { $ref: OPENAPI_REFS.requestIdHeader },
      },
    };
    responses[status] = withHeader;
  }
  responses.default ??= { $ref: OPENAPI_REFS.errorResponse };

  return { ...operation, parameters, responses };
}
