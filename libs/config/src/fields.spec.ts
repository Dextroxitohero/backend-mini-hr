import {
  FieldError,
  integer,
  oneOf,
  port,
  readField,
  secret,
  secretUrl,
  url,
  utcTimeZone,
} from './fields';

describe('port', () => {
  const spec = port({ default: 3000, description: 'puerto' });

  it('usa el default si la variable no está definida o está vacía', () => {
    expect(readField(spec, undefined)).toBe(3000);
    expect(readField(spec, '   ')).toBe(3000);
  });

  it('acepta un entero válido con espacios alrededor', () => {
    expect(readField(spec, ' 8080 ')).toBe(8080);
  });

  it.each(['abc', '3000abc', '-1', '0', '65536', '30.5', '1e3'])(
    'rechaza %p',
    (value) => {
      expect(() => readField(spec, value)).toThrow(
        'debe ser un entero entre 1 y 65535',
      );
    },
  );

  it('es obligatorio si no tiene default', () => {
    const required = port({ description: 'puerto' });
    expect(() => readField(required, undefined)).toThrow(FieldError);
  });

  it('rechaza un default inválido al declarar el esquema', () => {
    expect(() => port({ default: 0, description: 'puerto' })).toThrow();
  });
});

describe('oneOf', () => {
  const spec = oneOf(['a', 'b'] as const, { description: 'modo' });

  it('acepta un valor permitido', () => {
    expect(readField(spec, 'b')).toBe('b');
  });

  it('rechaza valores fuera de la lista sin repetir el valor', () => {
    expect(() => readField(spec, 'zzz-valor')).toThrow('debe ser uno de: a, b');
    expect(() => readField(spec, 'zzz-valor')).not.toThrow(/zzz-valor/);
  });
});

describe('url', () => {
  const spec = url({ protocols: ['http', 'https'], description: 'url' });

  it('acepta una URL con protocolo permitido', () => {
    expect(readField(spec, 'http://api.internal:3001')).toBe(
      'http://api.internal:3001',
    );
  });

  it('rechaza protocolos no permitidos y texto que no es URL', () => {
    expect(() => readField(spec, 'ftp://host')).toThrow('protocolo');
    expect(() => readField(spec, 'no es url')).toThrow('URL absoluta');
  });

  it('rechaza credenciales embebidas', () => {
    expect(() => readField(spec, 'http://user:pw@host')).toThrow(
      'credenciales',
    );
  });
});

describe('secret', () => {
  const spec = secret({ description: 'clave', minLength: 16 });

  it('es obligatorio y nunca tiene default', () => {
    expect(spec.defaultValue).toBeUndefined();
    expect(spec.secret).toBe(true);
    expect(() => readField(spec, undefined)).toThrow('obligatoria');
    expect(() => readField(spec, '')).toThrow('obligatoria');
  });

  it('acepta un valor con la longitud mínima', () => {
    const value = 'k'.repeat(10) + '9Zq#x1';
    expect(readField(spec, value)).toBe(value);
  });

  it('rechaza valores cortos sin incluirlos en el mensaje', () => {
    expect(() => readField(spec, 'corto-123')).toThrow(
      'debe tener al menos 16 caracteres',
    );
    expect(() => readField(spec, 'corto-123')).not.toThrow(/corto-123/);
  });

  it.each([
    'changeme',
    'CHANGE_ME',
    'password',
    '<tu-secreto>',
    '${SECRET}',
    'xxxxxxxxxxxxxxxxxxxx',
    'please-replace-me-with-a-long-value',
  ])('rechaza el placeholder %p', (value) => {
    expect(() => readField(spec, value)).toThrow('valor de ejemplo');
  });
});

describe('secretUrl', () => {
  const spec = secretUrl({ protocols: ['postgresql'], description: 'db' });

  it('acepta credenciales embebidas y se marca como secreto', () => {
    expect(spec.secret).toBe(true);
    expect(readField(spec, 'postgresql://app:s3cr3t@db:5432/minihr')).toBe(
      'postgresql://app:s3cr3t@db:5432/minihr',
    );
  });

  it('rechaza otro protocolo sin revelar la URL', () => {
    expect(() => readField(spec, 'mysql://app:s3cr3t@db/x')).toThrow(
      'protocolo postgresql',
    );
    expect(() => readField(spec, 'mysql://app:s3cr3t@db/x')).not.toThrow(
      /s3cr3t/,
    );
  });
});

describe('utcTimeZone', () => {
  const spec = utcTimeZone();

  it('es opcional', () => {
    expect(readField(spec, undefined)).toBeUndefined();
  });

  it('acepta UTC y Etc/UTC', () => {
    expect(readField(spec, 'UTC')).toBe('UTC');
    expect(readField(spec, 'Etc/UTC')).toBe('Etc/UTC');
  });

  it('rechaza otras zonas', () => {
    expect(() => readField(spec, 'America/Mexico_City')).toThrow('UTC');
  });
});

describe('integer', () => {
  const spec = integer({ min: 0, max: 10, default: 3, description: 'n' });

  it('usa el default y acepta enteros en rango', () => {
    expect(readField(spec, undefined)).toBe(3);
    expect(readField(spec, '0')).toBe(0);
    expect(readField(spec, '10')).toBe(10);
  });

  it.each(['-1', '11', '1.5', 'abc', '1e1', '9007199254740993'])(
    'rechaza %p',
    (value) => {
      expect(() => readField(spec, value)).toThrow(
        'debe ser un entero entre 0 y 10',
      );
    },
  );

  it('rechaza un default fuera de rango al declarar el esquema', () => {
    expect(() =>
      integer({ min: 1, max: 2, default: 5, description: 'n' }),
    ).toThrow();
  });
});
