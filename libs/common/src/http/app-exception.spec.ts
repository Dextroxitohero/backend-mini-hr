import { AppException } from './app-exception';
import { ERROR_CATALOG, codeForStatus } from './error-codes';

describe('catálogo de errores (contracts/API.md §5)', () => {
  it('cada código base tiene el estado HTTP del contrato', () => {
    expect(
      Object.fromEntries(
        Object.entries(ERROR_CATALOG).map(([code, v]) => [code, v.status]),
      ),
    ).toEqual({
      BAD_REQUEST: 400,
      VALIDATION_FAILED: 400,
      UNAUTHENTICATED: 401,
      FORBIDDEN: 403,
      NOT_FOUND: 404,
      CONFLICT: 409,
      PAYLOAD_TOO_LARGE: 413,
      UNSUPPORTED_MEDIA_TYPE: 415,
      BUSINESS_RULE_VIOLATION: 422,
      RATE_LIMITED: 429,
      INTERNAL_ERROR: 500,
      UPSTREAM_ERROR: 502,
      SERVICE_UNAVAILABLE: 503,
    });
  });

  it.each([
    [400, 'BAD_REQUEST'],
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [405, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [415, 'UNSUPPORTED_MEDIA_TYPE'],
    [418, 'BAD_REQUEST'],
    [422, 'BUSINESS_RULE_VIOLATION'],
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL_ERROR'],
    [502, 'UPSTREAM_ERROR'],
    [503, 'SERVICE_UNAVAILABLE'],
    [504, 'INTERNAL_ERROR'],
  ])('estado %i -> %s', (status, code) => {
    expect(codeForStatus(status)).toBe(code);
  });
});

describe('AppException', () => {
  it('usa estado y mensaje del catálogo para códigos base', () => {
    const e = new AppException('CONFLICT', { details: [{ field: 'rfc' }] });
    expect(e.getStatus()).toBe(409);
    expect(e.code).toBe('CONFLICT');
    expect(e.message).toBe(ERROR_CATALOG.CONFLICT.message);
    expect(e.details).toEqual([{ field: 'rfc' }]);
  });

  it('acepta códigos de módulo con estado y mensaje explícitos', () => {
    const e = new AppException('TENANT_SUSPENDED', {
      status: 403,
      message: 'La cuenta está suspendida.',
    });
    expect(e.getStatus()).toBe(403);
    expect(e.code).toBe('TENANT_SUSPENDED');
  });

  it('rechaza códigos que no son UPPER_SNAKE_CASE', () => {
    expect(() => new AppException('tenant-suspended' as 'CONFLICT')).toThrow(
      'UPPER_SNAKE_CASE',
    );
  });

  it('exige estado y mensaje para códigos fuera del catálogo', () => {
    expect(() => new AppException('TENANT_SUSPENDED' as 'CONFLICT')).toThrow(
      'requiere status y message',
    );
  });
});
