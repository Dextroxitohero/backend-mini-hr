import { DateTimePolicyError } from './errors';
import {
  civilDateParts,
  civilTimeParts,
  formatCivilDate,
  formatInstant,
  parseCivilTime,
} from './parse';
import type {
  CivilDate,
  CivilTime,
  Disambiguation,
  Instant,
  TimeZone,
} from './types';

/*
 * Conversión entre instantes UTC y fecha/hora civil en una zona IANA.
 * Nunca usa la zona del host: todo pasa por Intl con `timeZone` explícita y
 * por getters UTC de Date.
 */

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: TimeZone): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      era: 'short',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClockAt(epochMs: number, timeZone: TimeZone): WallClock {
  const parts: Record<string, string> = {};
  for (const p of formatterFor(timeZone).formatToParts(epochMs)) {
    parts[p.type] = p.value;
  }
  const yearOfEra = Number(parts.year);
  return {
    year: parts.era === 'BC' ? 1 - yearOfEra : yearOfEra,
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function utcMsOf(w: WallClock): number {
  const d = new Date(
    Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second),
  );
  d.setUTCFullYear(w.year);
  return d.getTime();
}

/** Offset (ms) de la zona en ese instante: local = UTC + offset. */
function offsetAt(epochMs: number, timeZone: TimeZone): number {
  const whole = Math.floor(epochMs / 1000) * 1000;
  return utcMsOf(wallClockAt(whole, timeZone)) - whole;
}

/** Fecha civil de un instante en la zona dada (p. ej. `fecha_jornada` de un marcaje). */
export function civilDateAt(instant: Instant, timeZone: TimeZone): CivilDate {
  const w = wallClockAt(Date.parse(instant), timeZone);
  return formatCivilDate(w);
}

/** Hora civil (`HH:mm:ss`) de un instante en la zona dada. */
export function civilTimeAt(instant: Instant, timeZone: TimeZone): CivilTime {
  const w = wallClockAt(Date.parse(instant), timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return parseCivilTime(`${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`);
}

/**
 * Convierte fecha + hora civil en una zona IANA al instante UTC.
 * Resuelve huecos y repeticiones por cambio de horario según `disambiguation`
 * (por defecto `compatible`, como Temporal).
 */
export function toInstant(
  date: CivilDate,
  time: CivilTime,
  timeZone: TimeZone,
  disambiguation: Disambiguation = 'compatible',
): Instant {
  const local = utcMsOf({ ...civilDateParts(date), ...civilTimeParts(time) });
  const before = offsetAt(local - DAY_MS, timeZone);
  const after = offsetAt(local + DAY_MS, timeZone);

  const candidates = [...new Set([before, after])]
    .map((offset) => local - offset)
    .filter((epoch) => epoch + offsetAt(epoch, timeZone) === local)
    .sort((a, b) => a - b);

  if (candidates.length === 1) {
    return formatInstant(new Date(candidates[0]));
  }

  if (candidates.length > 1) {
    if (disambiguation === 'reject') {
      throw new DateTimePolicyError(
        'AMBIGUOUS_LOCAL_TIME',
        'la hora local ocurre dos veces en esa zona (cambio de horario)',
      );
    }
    const pick =
      disambiguation === 'later' ? candidates.at(-1)! : candidates[0];
    return formatInstant(new Date(pick));
  }

  // Hueco: la hora local no existe (adelanto de reloj).
  if (disambiguation === 'reject') {
    throw new DateTimePolicyError(
      'NONEXISTENT_LOCAL_TIME',
      'la hora local no existe en esa zona (cambio de horario)',
    );
  }
  const epoch = disambiguation === 'earlier' ? local - after : local - before;
  return formatInstant(new Date(epoch));
}

/** Suma días a una fecha civil (aritmética de calendario, sin zona). */
export function addDays(date: CivilDate, days: number): CivilDate {
  if (!Number.isInteger(days)) {
    throw new DateTimePolicyError(
      'INVALID_CIVIL_DATE',
      'los días a sumar deben ser un entero',
    );
  }
  const ms = utcMsOf({
    ...civilDateParts(date),
    hour: 0,
    minute: 0,
    second: 0,
  });
  const d = new Date(ms + days * DAY_MS);
  return formatCivilDate({
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  });
}
