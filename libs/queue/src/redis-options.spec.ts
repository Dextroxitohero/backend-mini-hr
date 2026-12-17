import { redisOptionsFromUrl } from './redis-options';

describe('redisOptionsFromUrl', () => {
  it('convierte una URL con contraseña y base de datos', () => {
    expect(redisOptionsFromUrl('redis://:s3cr3t@127.0.0.1:56379/2')).toEqual({
      host: '127.0.0.1',
      port: 56379,
      password: 's3cr3t',
      db: 2,
      maxRetriesPerRequest: null,
    });
  });

  it('usa puerto 6379 y db 0 por defecto, y decodifica usuario/contraseña', () => {
    expect(redisOptionsFromUrl('redis://app%40mx:p%40ss%2Fw@redis')).toEqual({
      host: 'redis',
      port: 6379,
      username: 'app@mx',
      password: 'p@ss/w',
      db: 0,
      maxRetriesPerRequest: null,
    });
  });

  it('activa TLS con rediss://', () => {
    expect(redisOptionsFromUrl('rediss://:x1@cache.example:6380').tls).toEqual(
      {},
    );
  });

  it('siempre fija maxRetriesPerRequest en null (requisito de BullMQ)', () => {
    expect(redisOptionsFromUrl('redis://h').maxRetriesPerRequest).toBeNull();
  });

  it.each(['http://h:6379', 'redis://h/abc'])('rechaza %p', (url) => {
    expect(() => redisOptionsFromUrl(url)).toThrow(/REDIS_URL/);
  });

  it('no incluye la contraseña en el mensaje de error', () => {
    expect(() => redisOptionsFromUrl('redis://:s3cr3t@h/x')).not.toThrow(
      /s3cr3t/,
    );
  });
});
