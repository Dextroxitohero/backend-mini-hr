import {
  RequestContext,
  isValidRequestId,
  resolveRequestId,
} from './request-context';

describe('X-Request-Id', () => {
  it.each(['abc', 'abc-123.XYZ_9', 'a'.repeat(128), crypto.randomUUID()])(
    'acepta %p',
    (value) => {
      expect(isValidRequestId(value)).toBe(true);
      expect(resolveRequestId(value, () => 'nuevo')).toBe(value);
    },
  );

  it.each([
    '',
    'a'.repeat(129),
    'con espacio',
    'abc"}{"x',
    'línea\nnueva',
    'ñ',
  ])('reemplaza el valor inválido %p por uno generado', (value) => {
    expect(isValidRequestId(value)).toBe(false);
    expect(resolveRequestId(value, () => 'nuevo')).toBe('nuevo');
  });

  it('genera uno si falta o llega repetido', () => {
    expect(resolveRequestId(undefined, () => 'nuevo')).toBe('nuevo');
    expect(resolveRequestId(['a', 'b'], () => 'nuevo')).toBe('nuevo');
  });

  it('genera UUID por defecto', () => {
    expect(resolveRequestId(undefined)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe('RequestContext', () => {
  it('no hay contexto fuera de una petición', () => {
    expect(RequestContext.requestId()).toBeUndefined();
  });

  it('mantiene el requestId a través de await y aísla peticiones concurrentes', async () => {
    const seen: string[] = [];
    const handle = (id: string, delay: number) =>
      RequestContext.run({ requestId: id }, async () => {
        await new Promise((r) => setTimeout(r, delay));
        seen.push(`${id}:${RequestContext.requestId()}`);
      });

    await Promise.all([handle('a', 20), handle('b', 5)]);

    expect(seen.sort()).toEqual(['a:a', 'b:b']);
    expect(RequestContext.requestId()).toBeUndefined();
  });

  it('current() devuelve el store completo dentro de la petición', () => {
    expect(RequestContext.current()).toBeUndefined();
    const store = { requestId: 'req-store' };
    RequestContext.run(store, () => {
      expect(RequestContext.current()).toBe(store);
    });
    expect(RequestContext.current()).toBeUndefined();
  });
});
