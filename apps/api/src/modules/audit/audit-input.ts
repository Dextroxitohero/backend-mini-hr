import {
  AUDIT_ACTIONS,
  AUDIT_OUTCOMES,
  AUDIT_RESOURCE_TYPES,
  isAuditId,
  isAuditResourceId,
} from '@app/audit';
import type { AuditPosition, AuditSearchQuery } from '@app/audit';
import { formatInstant, parseInstant, validationFailed } from '@app/common';
import type { Fields, Issues } from '@app/common';

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
/** Valores de `sort` (contracts/API.md §13.2). */
export const AUDIT_SORTS = ['occurredAt', '-occurredAt'] as const;
export type AuditSort = (typeof AUDIT_SORTS)[number];
export const DEFAULT_AUDIT_SORT: AuditSort = '-occurredAt';

const DAY_MS = 86_400_000;
export const DEFAULT_RANGE_DAYS = 30;
export const MAX_RANGE_DAYS = 366;

/** Filtros del contrato; `limit`, `cursor` y `sort` no lo son. */
export const AUDIT_FILTERS = [
  'actorId',
  'resourceType',
  'resourceId',
  'action',
  'outcome',
  'requestId',
  'from',
  'to',
] as const;
export type AuditFilter = (typeof AUDIT_FILTERS)[number];

type AuditCriteria = Pick<AuditSearchQuery, AuditFilter>;

/** Consulta de `GET /audit-events`, validada. */
export interface SearchAuditInput {
  readonly criteria: AuditCriteria;
  readonly sort: AuditSort;
  readonly limit: number;
  readonly after?: AuditPosition;
}

/** Consulta de `GET /audit-events/export`, validada. */
export interface ExportAuditInput {
  readonly criteria: AuditCriteria;
  readonly sort: AuditSort;
  /** Nombres de los filtros que envió el cliente, sin sus valores. */
  readonly usedFilters: readonly AuditFilter[];
}

/**
 * Lanza un único `VALIDATION_FAILED` con todos los parámetros inválidos. Los
 * desconocidos se ignoran; los repetidos son inválidos (§11.4).
 */
export function parseSearchAudit(
  query: Fields,
  now: Date = new Date(),
): SearchAuditInput {
  const issues: Issues = [];
  const { limit = String(DEFAULT_PAGE_LIMIT), cursor } = query;
  const size =
    typeof limit === 'string' && /^\d{1,3}$/.test(limit) ? Number(limit) : 0;
  if (size < 1 || size > MAX_PAGE_LIMIT) {
    issues.push({ field: 'limit', issue: 'out_of_range' });
  }
  const sort = readSort(query, issues);
  // Sin un `sort` válido no se puede interpretar el cursor.
  const position =
    sort && typeof cursor === 'string'
      ? decodeAuditCursor(sort, cursor)
      : undefined;
  if (sort && cursor !== undefined && !position) {
    issues.push({ field: 'cursor', issue: 'invalid' });
  }
  const criteria = readCriteria(query, position?.to ?? now, issues);
  if (issues.length > 0 || !sort || !criteria) throw validationFailed(issues);
  return { criteria, sort, limit: size, after: position?.after };
}

/** Igual que la lista, pero sin páginas: `limit` y `cursor` se ignoran. */
export function parseExportAudit(
  query: Fields,
  now: Date = new Date(),
): ExportAuditInput {
  const issues: Issues = [];
  const sort = readSort(query, issues);
  const criteria = readCriteria(query, now, issues);
  if (issues.length > 0 || !sort || !criteria) throw validationFailed(issues);
  return {
    criteria,
    sort,
    usedFilters: AUDIT_FILTERS.filter((name) => query[name] !== undefined),
  };
}

const readSort = (query: Fields, issues: Issues): AuditSort | undefined =>
  query.sort === undefined
    ? DEFAULT_AUDIT_SORT
    : readOneOf(query, 'sort', AUDIT_SORTS, issues);

/** Valor del catálogo; otro, también repetido, añade `invalid`. */
function readOneOf<T extends string>(
  query: Fields,
  field: string,
  known: readonly T[],
  issues: Issues,
): T | undefined {
  const value = query[field];
  const match = known.find((candidate) => candidate === value);
  if (value !== undefined && !match) issues.push({ field, issue: 'invalid' });
  return match;
}

/** Filtros, con el rango siempre acotado; `undefined` si una fecha no vale. */
function readCriteria(
  query: Fields,
  defaultTo: Date,
  issues: Issues,
): AuditCriteria | undefined {
  const id = (
    field: AuditFilter,
    isValid: (value: unknown) => value is string = isAuditId,
  ): string | undefined => {
    const value = query[field];
    if (value === undefined) return undefined;
    if (isValid(value)) return value;
    issues.push({ field, issue: 'invalid' });
    return undefined;
  };
  const instant = (field: 'from' | 'to', byDefault: () => Date | undefined) => {
    if (query[field] === undefined) return byDefault();
    const date = parseZonedInstant(query[field]);
    if (!date) issues.push({ field, issue: 'invalid' });
    return date;
  };

  const filters = {
    actorId: id('actorId'),
    resourceType: readOneOf(
      query,
      'resourceType',
      AUDIT_RESOURCE_TYPES,
      issues,
    ),
    resourceId: id('resourceId', isAuditResourceId),
    action: readOneOf(query, 'action', AUDIT_ACTIONS, issues),
    outcome: readOneOf(query, 'outcome', AUDIT_OUTCOMES, issues),
    requestId: id('requestId'),
  };
  const to = instant('to', () => defaultTo);
  const from = instant(
    'from',
    () => to && new Date(to.getTime() - DEFAULT_RANGE_DAYS * DAY_MS),
  );
  if (!from || !to) return undefined;
  const span = to.getTime() - from.getTime();
  if (span <= 0) issues.push({ field: 'from', issue: 'invalid' });
  if (span > MAX_RANGE_DAYS * DAY_MS) {
    issues.push({ field: 'from', issue: 'out_of_range' });
  }
  return { ...filters, from, to };
}

const WITH_OFFSET = /^(.{19,23})([+-])([01]\d|2[0-3]):([0-5]\d)$/;

/** ISO 8601 con zona: `Z` o un desfase `±HH:mm` (contracts/API.md §13.2). */
function parseZonedInstant(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const [, local, sign, hours, minutes] = (WITH_OFFSET.exec(value) ?? []) as (
    string | undefined
  )[];
  try {
    const utc = new Date(parseInstant(local ? `${local}Z` : value));
    if (!local) return utc;
    const offsetMs = (Number(hours) * 60 + Number(minutes)) * 60_000;
    return new Date(utc.getTime() + (sign === '+' ? -offsetMs : offsetMs));
  } catch {
    return undefined;
  }
}

/**
 * Cursor opaco: el orden, el fin del rango y la posición del último evento de la
 * página. El fin evita que el rango por defecto se mueva entre páginas.
 *
 * No es secreto ni da acceso a nada: el ámbito sale siempre del contexto, así
 * que un cursor de otro tenant o inventado solo cambia desde dónde se lee.
 */
export const encodeAuditCursor = (
  sort: AuditSort,
  to: Date,
  { occurredAt, id }: AuditPosition,
): string =>
  Buffer.from(
    JSON.stringify([sort, formatInstant(to), formatInstant(occurredAt), id]),
  ).toString('base64url');

/** `undefined` si el cursor no es válido o es de otro `sort`. */
function decodeAuditCursor(
  sort: AuditSort,
  cursor: string,
): { readonly to: Date; readonly after: AuditPosition } | undefined {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (!Array.isArray(value) || value.length !== 4) return undefined;
    const [cursorSort, to, occurredAt, id] = value as unknown[];
    if (cursorSort !== sort || !isAuditId(id)) return undefined;
    return {
      to: new Date(parseInstant(to as string)),
      after: { occurredAt: new Date(parseInstant(occurredAt as string)), id },
    };
  } catch {
    return undefined;
  }
}
