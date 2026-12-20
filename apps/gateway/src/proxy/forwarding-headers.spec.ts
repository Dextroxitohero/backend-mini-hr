import {
  buildClientResponseHeaders,
  buildUpstreamHeaders,
} from './forwarding-headers';

const context = {
  requestId: 'req-1',
  clientIp: '198.51.100.4',
  protocol: 'https',
  host: 'app.mini-hr.mx',
};

describe('buildUpstreamHeaders', () => {
  it('conserva cabeceras de negocio y agrega las de reenvío del Gateway', () => {
    expect(
      buildUpstreamHeaders(
        {
          accept: 'application/json',
          'content-type': 'application/json',
          'content-length': '12',
          authorization: 'Bearer tok',
          cookie: 'sid=1',
          host: 'app.mini-hr.mx',
        },
        context,
      ),
    ).toEqual({
      accept: 'application/json',
      'content-type': 'application/json',
      'content-length': '12',
      authorization: 'Bearer tok',
      cookie: 'sid=1',
      'x-request-id': 'req-1',
      'x-forwarded-for': '198.51.100.4',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'app.mini-hr.mx',
    });
  });

  it('descarta cabeceras internas falsificadas por el cliente', () => {
    const out = buildUpstreamHeaders(
      {
        'x-mini-hr-user-id': 'admin',
        'X-Mini-Hr-Tenant': 't-otro',
        'x-forwarded-for': '6.6.6.6',
        'x-forwarded-host': 'evil.test',
        'x-forwarded-proto': 'http',
        forwarded: 'for=6.6.6.6',
        'x-real-ip': '6.6.6.6',
        'x-client-ip': '6.6.6.6',
        'x-request-id': 'del-cliente-sin-normalizar',
      },
      context,
    );
    expect(Object.keys(out).filter((k) => k.startsWith('x-mini-hr-'))).toEqual(
      [],
    );
    expect(out).toMatchObject({
      'x-forwarded-for': '198.51.100.4',
      'x-forwarded-host': 'app.mini-hr.mx',
      'x-forwarded-proto': 'https',
      'x-request-id': 'req-1',
    });
    expect(out).not.toHaveProperty('forwarded');
    expect(out).not.toHaveProperty('x-real-ip');
    expect(out).not.toHaveProperty('x-client-ip');
  });

  it('quita hop-by-hop y las cabeceras listadas en Connection', () => {
    const out = buildUpstreamHeaders(
      {
        connection: 'keep-alive, X-Borrar',
        'keep-alive': 'timeout=5',
        'transfer-encoding': 'chunked',
        upgrade: 'websocket',
        te: 'trailers',
        'proxy-authorization': 'Basic x',
        'x-borrar': 'si',
        'x-conservar': 'si',
      },
      context,
    );
    expect(out).toMatchObject({ 'x-conservar': 'si' });
    for (const h of [
      'connection',
      'keep-alive',
      'transfer-encoding',
      'upgrade',
      'te',
      'proxy-authorization',
      'x-borrar',
    ]) {
      expect(out).not.toHaveProperty(h);
    }
  });

  it('omite X-Forwarded-For/Host si no se conocen', () => {
    const out = buildUpstreamHeaders(
      {},
      { ...context, clientIp: undefined, host: undefined },
    );
    expect(out).toEqual({
      'x-request-id': 'req-1',
      'x-forwarded-proto': 'https',
    });
  });
});

describe('buildClientResponseHeaders', () => {
  it('quita metadatos internos y fija el X-Request-Id del Gateway', () => {
    expect(
      buildClientResponseHeaders(
        {
          'content-type': 'application/json',
          'set-cookie': ['sid=abc; HttpOnly'],
          'x-powered-by': 'Express',
          server: 'api-interna/1.0',
          'x-mini-hr-debug': 'interno',
          'x-request-id': 'otro',
          connection: 'close',
          'transfer-encoding': 'chunked',
        },
        'req-1',
      ),
    ).toEqual({
      'content-type': 'application/json',
      'set-cookie': ['sid=abc; HttpOnly'],
      'x-request-id': 'req-1',
    });
  });
});
