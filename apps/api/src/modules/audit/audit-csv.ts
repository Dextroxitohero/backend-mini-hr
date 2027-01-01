import type { AuditEvent } from '@app/audit';
import { formatInstant } from '@app/common';

/** Columnas del contrato, en su orden (contracts/API.md §13.2). */
const COLUMNS: readonly (readonly [
  name: string,
  read: (event: AuditEvent) => string | null | undefined,
])[] = [
  ['occurredAt', ({ occurredAt }) => formatInstant(occurredAt)],
  ['actorType', ({ actor }) => actor.type],
  ['actorId', ({ actor }) => actor.id],
  ['action', ({ action }) => action],
  ['resourceType', ({ resourceType }) => resourceType],
  ['resourceId', ({ resourceId }) => resourceId],
  ['tenantId', ({ tenantId }) => tenantId],
  ['companyId', ({ companyId }) => companyId],
  ['requestId', ({ requestId }) => requestId],
  ['outcome', ({ outcome }) => outcome],
  ['reason', ({ reason }) => reason],
  [
    'changes',
    ({ changes }) =>
      changes.map(({ field, change }) => `${field}:${change}`).join(';'),
  ],
];

const BOM = '\ufeff';

/**
 * Una hoja de cálculo ejecutaría como fórmula lo que empieza así: lleva `'`
 * delante. También cada tramo tras `;`: una con ese separador de listas parte ahí
 * la celda. Unas comillas delante no protegen: la hoja lee ahí un texto vacío y
 * evalúa el resto. Después se entrecomilla si hace falta (RFC 4180).
 */
function toCell(value: string | null | undefined): string {
  const text = value ?? '';
  const safe = text.replace(/(^|;)(?="*[=+\-@\t\r])/g, "$1'");
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** CSV de la exportación: BOM, cabecera y una línea CRLF por evento. */
export function toAuditCsv(events: readonly AuditEvent[]): string {
  const rows = [
    COLUMNS.map(([name]) => name),
    ...events.map((event) => COLUMNS.map(([, read]) => toCell(read(event)))),
  ];
  return BOM + rows.map((cells) => `${cells.join(',')}\r\n`).join('');
}
