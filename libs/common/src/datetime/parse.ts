import { DateTimePolicyError } from './errors';
import type { CivilDate, CivilTime, Instant, TimeZone } from './types';

const INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const CIVIL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CIVIL_TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

export interface CivilDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export interface CivilTimeParts {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function isRealDate(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  // Date.UTC trata años 0..99 como 1900+; se corrige con setUTCFullYear.
  d.setUTCFullYear(year);
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Valida un instante del contrato: UTC con sufijo `Z` (sin offsets) y fecha
 * real. Devuelve la forma canónica con milisegundos.
 */
export function parseInstant(value: string): Instant {
  const m = INSTANT_RE.exec(value);
  if (!m) {
    throw new DateTimePolicyError(
      'INVALID_INSTANT',
      'el instante debe ser ISO-8601 en UTC con sufijo Z (YYYY-MM-DDTHH:mm:ss[.SSS]Z)',
    );
  }
  const [year, month, day, hour, minute, second] = m
    .slice(1, 7)
    .map(Number) as [number, number, number, number, number, number];
  if (
    !isRealDate(year, month, day) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new DateTimePolicyError(
      'INVALID_INSTANT',
      'el instante no corresponde a una fecha y hora reales',
    );
  }
  return formatInstant(new Date(value));
}

/** Serializa un `Date` como instante del contrato. */
export function formatInstant(date: Date): Instant {
  if (Number.isNaN(date.getTime())) {
    throw new DateTimePolicyError('INVALID_INSTANT', 'fecha inválida');
  }
  return date.toISOString() as Instant;
}

/** Valida una fecha civil `YYYY-MM-DD` real (años bisiestos incluidos). */
export function parseCivilDate(value: string): CivilDate {
  const m = CIVIL_DATE_RE.exec(value);
  if (!m || !isRealDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
    throw new DateTimePolicyError(
      'INVALID_CIVIL_DATE',
      'la fecha civil debe ser una fecha real con formato YYYY-MM-DD',
    );
  }
  return value as CivilDate;
}

export function civilDateParts(date: CivilDate): CivilDateParts {
  const [year, month, day] = date.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return { year, month, day };
}

export function formatCivilDate(parts: CivilDateParts): CivilDate {
  return parseCivilDate(
    `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`,
  );
}

/** Valida una hora civil `HH:mm` o `HH:mm:ss` (00:00..23:59:59). Devuelve `HH:mm:ss`. */
export function parseCivilTime(value: string): CivilTime {
  const m = CIVIL_TIME_RE.exec(value);
  const hour = Number(m?.[1]);
  const minute = Number(m?.[2]);
  const second = Number(m?.[3] ?? '0');
  if (!m || hour > 23 || minute > 59 || second > 59) {
    throw new DateTimePolicyError(
      'INVALID_CIVIL_TIME',
      'la hora civil debe tener formato HH:mm o HH:mm:ss entre 00:00 y 23:59:59',
    );
  }
  return `${pad(hour)}:${pad(minute)}:${pad(second)}` as CivilTime;
}

export function civilTimeParts(time: CivilTime): CivilTimeParts {
  const [hour, minute, second = 0] = time.split(':').map(Number) as [
    number,
    number,
    number?,
  ];
  return { hour, minute, second };
}

let canonicalZones: ReadonlySet<string> | undefined;

function supportedZones(): ReadonlySet<string> {
  canonicalZones ??= new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);
  return canonicalZones;
}

/**
 * Valida una zona IANA. Solo se aceptan identificadores canónicos del ICU de
 * Node (`America/Mexico_City`) y `UTC`, con mayúsculas exactas. Se rechazan
 * abreviaturas (`CST`), offsets (`+06:00`, `Etc/GMT+6`) y alias (`US/Pacific`).
 */
export function parseTimeZone(value: string): TimeZone {
  if (!supportedZones().has(value)) {
    throw new DateTimePolicyError(
      'INVALID_TIME_ZONE',
      'la zona horaria debe ser un identificador IANA canónico (p. ej. America/Mexico_City)',
    );
  }
  return value as TimeZone;
}
