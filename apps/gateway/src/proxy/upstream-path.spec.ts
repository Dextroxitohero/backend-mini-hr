import { resolveUpstreamPath } from './upstream-path';

describe('resolveUpstreamPath', () => {
  it.each([
    ['/api/v1', '/api/v1'],
    ['/api/v1/', '/api/v1/'],
    [
      '/api/v1/employees?limit=20&cursor=abc',
      '/api/v1/employees?limit=20&cursor=abc',
    ],
    ['/api/v1/a/./b', '/api/v1/a/b'],
    ['/api/v1/a/../b', '/api/v1/b'],
    ['/api/v1/caf%C3%A9', '/api/v1/caf%C3%A9'],
  ])('reenvía %p como %p', (input, expected) => {
    expect(resolveUpstreamPath(input)).toEqual({
      kind: 'proxied',
      pathAndQuery: expected,
    });
  });

  it.each([
    '/',
    '/health',
    '/ready',
    '/admin',
    '/api',
    '/api/v1foo',
    '/API/v1/x',
    '/api/v2/x',
    '/webhooks',
    '/webhooks/',
    '/webhooks/stripe',
    '/webhooks/email-provider/',
    '/webhooks/email-provider/otro',
    '/webhooks/email-provider-2',
    '/webhooks/email-provider/../../health',
    '/webhooks/./email-provider',
    '/webhooks/email%2dprovider',
    '/Webhooks/email-provider',
    '/api/../webhooks/email-provider',
  ])('no reenvía %p (sigue a Nest)', (input) => {
    expect(resolveUpstreamPath(input)).toEqual({ kind: 'not-proxied' });
  });

  it.each(['/webhooks/email-provider', '/webhooks/email-provider?token=x'])(
    'reenvía el webhook declarado, %p, sin la query',
    (input) => {
      expect(resolveUpstreamPath(input)).toEqual({
        kind: 'proxied',
        pathAndQuery: '/webhooks/email-provider',
      });
    },
  );

  it.each([
    '/api/v1/../admin',
    '/api/v1/../../webhooks/email-provider',
    '/api/v1/%2e%2e/admin',
    '/api/v1/%2E%2E/admin',
    '/api/v1/..%2fadmin',
    '/api/v1/a%2f..%2f..%2fadmin',
    '/api/v1/a%5c..%5cadmin',
    '/api/v1/a\\..\\admin',
  ])('rechaza %p (escapa o disfraza el prefijo)', (input) => {
    expect(resolveUpstreamPath(input)).toEqual({ kind: 'invalid' });
  });
});
