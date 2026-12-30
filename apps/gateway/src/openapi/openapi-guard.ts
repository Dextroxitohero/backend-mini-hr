import { AppException } from '@app/common';
import type { NextFunction, Request, Response } from 'express';
import { discardUnusedBody } from '../proxy/discard-body';
import { PROXIED_PREFIX, resolveUpstreamPath } from '../proxy/upstream-path';

/** Documento OpenAPI que publica la API interna (contracts/API.md §2, §9). */
export const OPENAPI_JSON_PATH = `${PROXIED_PREFIX}/openapi.json`;

/**
 * Ambientes con OpenAPI público (D-API-3: solo dev/staging). Debe coincidir
 * con la lista de la API interna; cualquier otro valor lo bloquea.
 */
const OPENAPI_ENVIRONMENTS: readonly string[] = [
  'development',
  'test',
  'staging',
];

export function isOpenApiExposed(nodeEnv: string): boolean {
  return OPENAPI_ENVIRONMENTS.includes(nodeEnv);
}

/**
 * Defensa en profundidad del Gateway: fuera de dev/staging responde 404 a
 * `/api/v1/openapi.json` sin reenviarlo, aunque la API interna se hubiera
 * configurado por error con otro `NODE_ENV`. Se compara la ruta normalizada
 * (sin query, `.`/`..` resueltos, sin distinguir mayúsculas ni barra final)
 * para que variantes de la URL no lo eludan. Registrar antes del proxy. Al
 * bloquear, descarta el cuerpo con tope (`maxBodyBytes`).
 */
export function openApiGuard(nodeEnv: string, maxBodyBytes: number) {
  const exposed = isOpenApiExposed(nodeEnv);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (exposed) {
      next();
      return;
    }
    const resolved = resolveUpstreamPath(req.originalUrl);
    if (resolved.kind === 'proxied') {
      const path = (resolved.pathAndQuery.split('?')[0] ?? '')
        .replace(/\/+$/, '')
        .toLowerCase();
      if (path === OPENAPI_JSON_PATH) {
        discardUnusedBody(req, res, maxBodyBytes);
        next(new AppException('NOT_FOUND'));
        return;
      }
    }
    next();
  };
}
