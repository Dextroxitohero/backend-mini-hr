import type { INestApplication } from '@nestjs/common';
import type { NodeEnv } from '@app/config';
import type { Request, Response } from 'express';
import { OPENAPI_JSON_PATH } from './api-version';
import { buildOpenApiDocument } from './openapi-document';

/**
 * Ambientes donde se publica `openapi.json` (D-API-3: solo dev/staging).
 * Lista de permitidos: cualquier otro valor —incluido `production`— no lo
 * monta (fail-closed).
 */
const OPENAPI_ENVIRONMENTS: readonly NodeEnv[] = [
  'development',
  'test',
  'staging',
];

export function isOpenApiExposed(nodeEnv: string): boolean {
  return (OPENAPI_ENVIRONMENTS as readonly string[]).includes(nodeEnv);
}

/**
 * Publica `GET /api/v1/openapi.json` en la API interna (el Gateway lo sirve
 * vía su proxy de `/api/v1/*`). En producción la ruta no se registra: la
 * petición cae en el 404 de Nest y el filtro global responde con el envelope.
 *
 * Es pública: se monta en el adaptador HTTP, fuera de los guards de Nest, y por
 * eso no lleva `@Public`. `api.module.spec.ts` la exceptúa de forma explícita.
 *
 * Llamar después de `applyApiVersioning` y antes de `app.init()`/`listen()`.
 * Devuelve `true` si la ruta quedó montada.
 */
export function setupOpenApi(app: INestApplication, nodeEnv: string): boolean {
  if (!isOpenApiExposed(nodeEnv)) return false;

  // Se genera una vez al arrancar: el documento no cambia en tiempo de ejecución.
  const document = buildOpenApiDocument(app);
  const body = JSON.stringify(document);
  app
    .getHttpAdapter()
    .get(OPENAPI_JSON_PATH, (_req: Request, res: Response): void => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(body);
    });
  return true;
}
