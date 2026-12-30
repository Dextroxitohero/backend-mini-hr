import type { NextFunction, Request, Response } from 'express';

/**
 * Middleware Express que descarta las cabeceras condicionales de caché: ni la
 * API ni el Gateway responden `304` (contracts/API.md §5.1). Quitar el `ETag`
 * no basta, porque Express responde `304` a `If-None-Match: *` aunque la
 * respuesta no lo lleve. En el Gateway se registra antes del proxy para que
 * tampoco lleguen a la API interna.
 */
export function ignoreCacheConditionals(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  delete req.headers['if-none-match'];
  delete req.headers['if-modified-since'];
  next();
}
