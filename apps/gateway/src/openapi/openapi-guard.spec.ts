import { AppException } from '@app/common';
import type { Request, Response } from 'express';
import { isOpenApiExposed, openApiGuard } from './openapi-guard';

function run(nodeEnv: string, originalUrl: string): unknown {
  const next = jest.fn<void, [unknown?]>();
  const req = { originalUrl, headers: {} } as Request;
  openApiGuard(nodeEnv, 1024)(req, {} as Response, next);
  expect(next).toHaveBeenCalledTimes(1);
  return next.mock.calls[0]?.[0];
}

describe('openApiGuard (Gateway, D-API-3)', () => {
  it.each([
    '/api/v1/openapi.json',
    '/api/v1/openapi.json?x=1',
    '/api/v1/openapi.json/',
    '/api/v1/OpenAPI.JSON',
    '/api/v1/./openapi.json',
    '/api/v1/x/../openapi.json',
  ])('en producción bloquea %s con 404 NOT_FOUND', (url) => {
    const error = run('production', url);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).getStatus()).toBe(404);
    expect((error as AppException).code).toBe('NOT_FOUND');
  });

  it('en producción deja pasar el resto de rutas', () => {
    expect(run('production', '/api/v1/users')).toBeUndefined();
    expect(run('production', '/api/v1/openapi.jsonx')).toBeUndefined();
    expect(run('production', '/health')).toBeUndefined();
  });

  it('fuera de producción deja pasar el documento al proxy', () => {
    expect(run('development', '/api/v1/openapi.json')).toBeUndefined();
    expect(run('staging', '/api/v1/openapi.json')).toBeUndefined();
  });

  it('es fail-closed ante ambientes desconocidos', () => {
    expect(isOpenApiExposed('production')).toBe(false);
    expect(isOpenApiExposed('prod')).toBe(false);
    expect(isOpenApiExposed('staging')).toBe(true);
  });
});
