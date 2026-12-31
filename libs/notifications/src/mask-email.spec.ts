import { maskEmail } from './mask-email';

describe('maskEmail (contrato §12.1)', () => {
  it.each([
    ['juan@mail.empresa.com', 'j***@m***.com'],
    ['ana@empresa.com.mx', 'a***@e***.mx'],
    ['a@b.co', 'a***@b***.co'],
    ['ñandú@example.com', 'ñ***@e***.com'],
    ['😀x@example.com', '😀***@e***.com'],
  ])('%s → %s', (address, masked) => {
    expect(maskEmail(address)).toBe(masked);
  });

  it.each([
    '',
    'sin-arroba',
    '@example.com',
    'a@',
    'a@localhost',
    'a@.com',
    'a@example.',
    'a@example.c',
    'a@example.xn--p1ai',
    'a@example.c0m',
    'a@b@example.com',
    ' a@example.com',
    '\u0000a@example.com',
  ])('null si no se puede enmascarar: %j', (address) => {
    expect(maskEmail(address)).toBeNull();
  });
});
