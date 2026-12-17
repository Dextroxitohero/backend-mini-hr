import { DateTimePolicyError } from './errors';
import {
  formatInstant,
  parseCivilDate,
  parseCivilTime,
  parseInstant,
  parseTimeZone,
} from './parse';

/** Ayuda de pruebas: devuelve el código de `DateTimePolicyError` lanzado, o 'NO_ERROR'/'OTHER_ERROR'. */
function errorCodeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof DateTimePolicyError ? error.code : 'OTHER_ERROR';
  }
  return 'NO_ERROR';
}

describe('parseInstant', () => {
  it.each([
    ['2026-12-16T18:30:00Z', '2026-12-16T18:30:00.000Z'],
    ['2026-12-16T18:30:00.5Z', '2026-12-16T18:30:00.500Z'],
    ['2026-12-16T18:30:00.123Z', '2026-12-16T18:30:00.123Z'],
    ['2028-02-29T00:00:00Z', '2028-02-29T00:00:00.000Z'],
  ])('acepta %p y devuelve la forma canónica', (input, expected) => {
    expect(parseInstant(input)).toBe(expected);
  });

  it.each([
    '2026-12-16T18:30:00+00:00',
    '2026-12-16T12:30:00-06:00',
    '2026-12-16T18:30:00',
    '2026-12-16 18:30:00Z',
    '2026-02-29T00:00:00Z',
    '2026-12-16T24:00:00Z',
    '2026-12-16T18:60:00Z',
    '2026-12-16T18:30:00.1234Z',
    '1734373800000',
  ])('rechaza %p (offset, sin Z o fecha irreal)', (input) => {
    expect(errorCodeOf(() => parseInstant(input))).toBe('INVALID_INSTANT');
  });

  it('el error no repite el valor recibido', () => {
    expect(() => parseInstant('valor-del-cliente')).not.toThrow(
      /valor-del-cliente/,
    );
  });
});

describe('formatInstant', () => {
  it('serializa en UTC con Z y milisegundos', () => {
    expect(formatInstant(new Date(Date.UTC(2026, 11, 16, 18, 30)))).toBe(
      '2026-12-16T18:30:00.000Z',
    );
  });

  it('rechaza fechas inválidas', () => {
    expect(() => formatInstant(new Date('x'))).toThrow(DateTimePolicyError);
  });
});

describe('parseCivilDate', () => {
  it.each(['2026-12-16', '2028-02-29', '2000-02-29', '0001-01-01'])(
    'acepta %p',
    (input) => {
      expect(parseCivilDate(input)).toBe(input);
    },
  );

  it.each([
    '2026-02-29',
    '1900-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-04-31',
    '2026-1-05',
    '2026-12-16T00:00:00Z',
    '16/12/2026',
  ])('rechaza %p', (input) => {
    expect(errorCodeOf(() => parseCivilDate(input))).toBe('INVALID_CIVIL_DATE');
  });
});

describe('parseCivilTime', () => {
  it.each([
    ['07:00', '07:00:00'],
    ['00:00:00', '00:00:00'],
    ['23:59:59', '23:59:59'],
  ])('acepta %p como %p', (input, expected) => {
    expect(parseCivilTime(input)).toBe(expected);
  });

  it.each(['24:00', '7:00', '12:60', '12:00:60', '12:00Z', '12:00-06:00'])(
    'rechaza %p',
    (input) => {
      expect(errorCodeOf(() => parseCivilTime(input))).toBe(
        'INVALID_CIVIL_TIME',
      );
    },
  );
});

describe('parseTimeZone', () => {
  it.each([
    'America/Mexico_City',
    'America/Tijuana',
    'America/Cancun',
    'America/Hermosillo',
    'UTC',
  ])('acepta la zona IANA canónica %p', (input) => {
    expect(parseTimeZone(input)).toBe(input);
  });

  it.each([
    'CST',
    'EST',
    'GMT',
    '+06:00',
    '-06:00',
    'Etc/GMT+6',
    'US/Pacific',
    'Mexico/General',
    'america/mexico_city',
    'America/Atlantida',
    '',
  ])('rechaza %p (abreviatura, offset, alias o desconocida)', (input) => {
    expect(errorCodeOf(() => parseTimeZone(input))).toBe('INVALID_TIME_ZONE');
  });
});
