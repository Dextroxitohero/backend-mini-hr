import type { Request, Response } from 'express';
import { ignoreCacheConditionals } from '@app/common';

function run(headers: Record<string, string>) {
  const req = { headers: { ...headers } };
  const next = jest.fn<void, [unknown?]>();
  ignoreCacheConditionals(req as unknown as Request, {} as Response, next);
  return { headers: req.headers, next };
}

describe('ignoreCacheConditionals', () => {
  it('descarta If-None-Match e If-Modified-Since y continúa', () => {
    const { headers, next } = run({
      'if-none-match': '*',
      'if-modified-since': 'Fri, 01 Jan 2100 00:00:00 GMT',
    });
    expect(headers).toEqual({});
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it('conserva las demás cabeceras, incluido If-Match', () => {
    const others = {
      accept: 'application/json',
      'if-match': '"v1"',
      'x-request-id': 'req-sintetico',
    };
    const { headers, next } = run({ ...others, 'if-none-match': '"v1"' });
    expect(headers).toEqual(others);
    expect(next).toHaveBeenCalledWith();
  });
});
