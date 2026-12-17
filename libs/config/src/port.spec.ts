import { resolvePort } from './port';

describe('resolvePort', () => {
  it('usa el puerto de desarrollo cuando la variable no está definida', () => {
    expect(resolvePort(undefined, 3000)).toBe(3000);
  });

  it('usa el puerto de desarrollo cuando la variable está vacía', () => {
    expect(resolvePort('   ', 3001)).toBe(3001);
  });

  it('acepta un entero válido', () => {
    expect(resolvePort(' 8080 ', 3000)).toBe(8080);
  });

  it.each(['abc', '3000abc', '-1', '0', '65536', '30.5', '1e3'])(
    'rechaza el valor inválido %p',
    (value) => {
      expect(() => resolvePort(value, 3000, 'GATEWAY_PORT')).toThrow(
        'GATEWAY_PORT debe ser un entero entre 1 y 65535',
      );
    },
  );

  it('rechaza un puerto de desarrollo inválido', () => {
    expect(() => resolvePort(undefined, 0)).toThrow();
  });
});
