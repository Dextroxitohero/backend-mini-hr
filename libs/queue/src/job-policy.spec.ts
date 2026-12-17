import {
  DEFAULT_JOB_OPTIONS,
  assertQueueName,
  deadLetterQueueName,
  exponentialRetryDelays,
} from './job-policy';

describe('política por defecto de jobs', () => {
  it('reintenta 5 veces con backoff exponencial de 2 s', () => {
    expect(DEFAULT_JOB_OPTIONS.attempts).toBe(5);
    expect(DEFAULT_JOB_OPTIONS.backoff).toEqual({
      type: 'exponential',
      delay: 2000,
    });
    expect(exponentialRetryDelays(5, 2000)).toEqual([2000, 4000, 8000, 16000]);
  });

  it('conserva completados 1 día y fallidos 14 días', () => {
    expect(DEFAULT_JOB_OPTIONS.removeOnComplete).toEqual({
      age: 86_400,
      count: 1000,
    });
    expect(DEFAULT_JOB_OPTIONS.removeOnFail).toEqual({ age: 14 * 86_400 });
  });

  it('está congelada', () => {
    expect(Object.isFrozen(DEFAULT_JOB_OPTIONS)).toBe(true);
  });

  it('sin reintentos no hay retrasos', () => {
    expect(exponentialRetryDelays(1, 2000)).toEqual([]);
  });
});

describe('nombres de cola', () => {
  it('la DLQ es <cola>.dlq', () => {
    expect(deadLetterQueueName('email')).toBe('email.dlq');
  });

  it.each(['Email', 'email:send', 'email.dlq', '1email', '', 'correo_salida'])(
    'rechaza %p',
    (name) => {
      expect(() => assertQueueName(name)).toThrow('kebab-case');
    },
  );
});
