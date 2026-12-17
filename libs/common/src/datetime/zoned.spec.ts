import { DateTimePolicyError } from './errors';
import {
  parseCivilDate,
  parseCivilTime,
  parseInstant,
  parseTimeZone,
} from './parse';
import { addDays, civilDateAt, civilTimeAt, toInstant } from './zoned';

/** Ayuda de pruebas: devuelve el código de `DateTimePolicyError` lanzado, o 'NO_ERROR'/'OTHER_ERROR'. */
function errorCodeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof DateTimePolicyError ? error.code : 'OTHER_ERROR';
  }
  return 'NO_ERROR';
}

const MX = parseTimeZone('America/Mexico_City');
const TIJUANA = parseTimeZone('America/Tijuana');
const UTC = parseTimeZone('UTC');
const date = parseCivilDate;
const time = parseCivilTime;

describe('civilDateAt / civilTimeAt', () => {
  it('la fecha civil depende de la zona, no del día UTC (fecha_jornada)', () => {
    const instant = parseInstant('2026-12-17T03:30:00Z');
    expect(civilDateAt(instant, MX)).toBe('2026-12-16');
    expect(civilTimeAt(instant, MX)).toBe('21:30:00');
    expect(civilDateAt(instant, UTC)).toBe('2026-12-17');
  });

  it('respeta el horario de verano de Tijuana', () => {
    expect(civilTimeAt(parseInstant('2026-07-01T15:00:00Z'), TIJUANA)).toBe(
      '08:00:00',
    );
    expect(civilTimeAt(parseInstant('2026-12-01T15:00:00Z'), TIJUANA)).toBe(
      '07:00:00',
    );
  });
});

describe('toInstant', () => {
  it('Ciudad de México es UTC-6 todo el año (sin horario de verano desde 2022)', () => {
    expect(toInstant(date('2026-07-01'), time('08:00'), MX)).toBe(
      '2026-07-01T14:00:00.000Z',
    );
    expect(toInstant(date('2026-12-16'), time('08:00'), MX)).toBe(
      '2026-12-16T14:00:00.000Z',
    );
  });

  it('hace ida y vuelta con civilDateAt/civilTimeAt', () => {
    const instant = toInstant(date('2026-12-16'), time('23:15:30'), MX);
    expect(instant).toBe('2026-12-17T05:15:30.000Z');
    expect(civilDateAt(instant, MX)).toBe('2026-12-16');
    expect(civilTimeAt(instant, MX)).toBe('23:15:30');
  });

  describe('hueco: 2026-03-08 02:30 no existe en Tijuana', () => {
    const d = date('2026-03-08');
    const t = time('02:30');

    it('compatible y later avanzan a 03:30 PDT', () => {
      expect(toInstant(d, t, TIJUANA)).toBe('2026-03-08T10:30:00.000Z');
      expect(toInstant(d, t, TIJUANA, 'later')).toBe(
        '2026-03-08T10:30:00.000Z',
      );
      expect(civilTimeAt(toInstant(d, t, TIJUANA), TIJUANA)).toBe('03:30:00');
    });

    it('earlier retrocede a 01:30 PST', () => {
      expect(toInstant(d, t, TIJUANA, 'earlier')).toBe(
        '2026-03-08T09:30:00.000Z',
      );
    });

    it('reject lanza NONEXISTENT_LOCAL_TIME', () => {
      expect(errorCodeOf(() => toInstant(d, t, TIJUANA, 'reject'))).toBe(
        'NONEXISTENT_LOCAL_TIME',
      );
    });
  });

  describe('repetición: 2026-11-01 01:30 ocurre dos veces en Tijuana', () => {
    const d = date('2026-11-01');
    const t = time('01:30');

    it('compatible y earlier toman la primera (PDT)', () => {
      expect(toInstant(d, t, TIJUANA)).toBe('2026-11-01T08:30:00.000Z');
      expect(toInstant(d, t, TIJUANA, 'earlier')).toBe(
        '2026-11-01T08:30:00.000Z',
      );
    });

    it('later toma la segunda (PST)', () => {
      expect(toInstant(d, t, TIJUANA, 'later')).toBe(
        '2026-11-01T09:30:00.000Z',
      );
    });

    it('reject lanza AMBIGUOUS_LOCAL_TIME', () => {
      expect(errorCodeOf(() => toInstant(d, t, TIJUANA, 'reject'))).toBe(
        'AMBIGUOUS_LOCAL_TIME',
      );
    });
  });
});

describe('addDays', () => {
  it.each([
    ['2026-12-31', 1, '2027-01-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2026-02-28', 1, '2026-03-01'],
    ['2026-03-08', 1, '2026-03-09'],
    ['2026-03-01', -1, '2026-02-28'],
    ['2026-12-16', 0, '2026-12-16'],
  ])('%s + %i días = %s', (from, days, expected) => {
    expect(addDays(date(from), days)).toBe(expected);
  });

  it('rechaza días no enteros', () => {
    expect(() => addDays(date('2026-12-16'), 1.5)).toThrow();
  });
});

describe('independencia de la zona del host', () => {
  const originalTz = process.env.TZ;

  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it.each(['UTC', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/Tijuana'])(
    'produce los mismos resultados con TZ del proceso = %s',
    (hostTz) => {
      process.env.TZ = hostTz;
      expect(toInstant(date('2026-03-08'), time('02:30'), TIJUANA)).toBe(
        '2026-03-08T10:30:00.000Z',
      );
      expect(civilDateAt(parseInstant('2026-12-17T03:30:00Z'), MX)).toBe(
        '2026-12-16',
      );
      expect(addDays(date('2026-03-08'), 1)).toBe('2026-03-09');
    },
  );
});
