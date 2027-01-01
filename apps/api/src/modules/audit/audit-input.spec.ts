import { AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES } from '@app/audit';
import type { AppException } from '@app/common';
import {
  encodeAuditCursor,
  parseExportAudit,
  parseSearchAudit,
} from './audit-input';

const DAY = 86_400_000;
const NOW = new Date('2027-01-01T12:00:00.000Z');
const before = (days: number, ms = 0) =>
  new Date(NOW.getTime() - days * DAY - ms).toISOString();

const search = (query: Record<string, unknown> = {}) =>
  parseSearchAudit(query, NOW);
const exporting = (query: Record<string, unknown> = {}) =>
  parseExportAudit(query, NOW);

const issuesOf = (parse: () => unknown): unknown => {
  try {
    parse();
  } catch (error) {
    const { code, details } = error as AppException;
    expect(code).toBe('VALIDATION_FAILED');
    return details;
  }
  return [];
};
/** Los errores de la lista; los de la exportación tienen que ser los mismos. */
const issues = (query: Record<string, unknown>) => {
  const found = issuesOf(() => search(query));
  expect(issuesOf(() => exporting(query))).toEqual(found);
  return found;
};

describe('consulta de auditoría (contracts/API.md §13.2)', () => {
  it('sin parámetros: 30 días hasta ahora, 20 por página, del más reciente al más antiguo', () => {
    expect(search()).toEqual({
      criteria: { from: new Date(before(30)), to: NOW },
      sort: '-occurredAt',
      limit: 20,
    });
    expect(exporting()).toEqual({
      criteria: { from: new Date(before(30)), to: NOW },
      sort: '-occurredAt',
      usedFilters: [],
    });
  });

  it('sin `now`, usa la hora del servidor', () => {
    const start = Date.now();
    for (const { criteria } of [parseSearchAudit({}), parseExportAudit({})]) {
      expect(criteria.to.getTime()).toBeGreaterThanOrEqual(start);
      expect(criteria.to.getTime()).toBeLessThanOrEqual(Date.now());
    }
  });

  it('acepta todos los filtros y los pasa tal cual', () => {
    const filters = {
      actorId: 'usuario-a',
      resourceType: 'role-assignment',
      resourceId: 'm-1/r-1',
      action: 'role-assignment.create',
      outcome: 'denied',
      requestId: 'req-1',
    };
    const range = { from: before(2), to: before(1) };
    const query = { ...filters, ...range, sort: 'occurredAt' };
    const criteria = {
      ...filters,
      from: new Date(range.from),
      to: new Date(range.to),
    };
    expect(search({ ...query, limit: '100' })).toEqual({
      criteria,
      sort: 'occurredAt',
      limit: 100,
    });
    expect(exporting(query)).toEqual({
      criteria,
      sort: 'occurredAt',
      usedFilters: [...Object.keys(filters), 'from', 'to'],
    });
  });

  it('acepta todo el catálogo de acciones y de recursos', () => {
    for (const action of AUDIT_ACTIONS) expect(issues({ action })).toEqual([]);
    for (const resourceType of AUDIT_RESOURCE_TYPES) {
      expect(issues({ resourceType })).toEqual([]);
    }
  });

  it('ignora los parámetros desconocidos, también un tenantId', () => {
    const query = { tenantId: 'tenant-b', companyId: 'e-9', otro: ['x'] };
    expect(search(query)).toEqual(search());
    expect(exporting(query)).toEqual(exporting());
  });

  it.each([
    ['resourceType', 'widget'],
    ['resourceType', 'Role'],
    ['action', 'role.destroy'],
    ['action', ''],
    ['outcome', 'failed'],
    ['sort', 'id'],
    ['sort', '--occurredAt'],
    ['actorId', ''],
    ['actorId', 'x'.repeat(129)],
    ['actorId', 'a\u0000b'],
    ['actorId', 'a\u007fb'],
    ['resourceId', ''],
    ['resourceId', 'x'.repeat(258)],
    ['resourceId', 'a\nb'],
    ['requestId', ''],
    ['requestId', 'x'.repeat(129)],
    ['requestId', 'a\tb'],
    ['from', ''],
    ['from', 'ayer'],
    ['from', '2026-12-31'],
    ['from', '2026-12-31T00:00:00'],
    ['from', '2026-02-30T00:00:00Z'],
    ['from', '2026-12-31T00:00:00-06:00'],
    ['from', '2026-12-31T00:00:00.000+05:30'],
    ['from', '2026-12-31T00:00:00+00:00'],
    ['from', '2026-12-31T00:00:00 06:00'],
    ['from', '2026-12-31T00:00:00Z-06:00'],
    ['from', '1767139200000'],
    ['to', 'mañana'],
    ['to', '2026-12-31T00:00:00-06:00'],
  ])('%s=%j es inválido', (field, value) => {
    expect(issues({ [field]: value })).toEqual([{ field, issue: 'invalid' }]);
  });

  it.each([
    'actorId',
    'resourceType',
    'resourceId',
    'action',
    'outcome',
    'requestId',
    'from',
    'to',
    'sort',
  ])('%s repetido es inválido', (field) => {
    const value = ['role', 'role'];
    expect(issues({ [field]: value })).toEqual([{ field, issue: 'invalid' }]);
  });

  it('los ids llegan hasta su límite exacto', () => {
    expect(
      issues({
        actorId: 'x'.repeat(128),
        requestId: 'x'.repeat(128),
        resourceId: 'x'.repeat(257),
      }),
    ).toEqual([]);
  });

  it.each([
    ['actorId', 128],
    ['requestId', 128],
    ['resourceId', 257],
  ])('%s se mide en code points: %d emojis, no uno más', (field, max) => {
    expect(issues({ [field]: '😀'.repeat(max) })).toEqual([]);
    expect(issues({ [field]: '😀'.repeat(max + 1) })).toEqual([
      { field, issue: 'invalid' },
    ]);
  });

  // Un solo carácter visible con varios code points: cuenta cada uno (§11.4).
  it.each([
    ['actorId', 128],
    ['requestId', 128],
    ['resourceId', 257],
  ])('%s no se mide en grafemas: %d code points', (field, max) => {
    for (const grapheme of ['👍🏽', '👩‍💻', 'e\u0301']) {
      const size = [...grapheme].length;
      const longest =
        grapheme.repeat(Math.floor(max / size)) + 'x'.repeat(max % size);
      expect(issues({ [field]: longest })).toEqual([]);
      expect(issues({ [field]: `${longest}x` })).toEqual([
        { field, issue: 'invalid' },
      ]);
    }
  });

  it.each(['0', '101', '-1', '1.5', 'x', '', '1e1', ' 5', ['5', '5']])(
    'limit=%j está fuera de rango, y la exportación lo ignora',
    (limit) => {
      expect(issuesOf(() => search({ limit }))).toEqual([
        { field: 'limit', issue: 'out_of_range' },
      ]);
      expect(exporting({ limit })).toEqual(exporting());
    },
  );

  it.each([1, 100])('admite limit=%d', (limit) => {
    expect(search({ limit: String(limit) }).limit).toBe(limit);
  });

  it('informa de todos los errores a la vez', () => {
    expect(
      issuesOf(() =>
        search({ limit: '0', sort: 'x', cursor: 'x', action: 'x', from: 'x' }),
      ),
    ).toEqual([
      { field: 'limit', issue: 'out_of_range' },
      // Sin un `sort` válido, el cursor no se puede juzgar.
      { field: 'sort', issue: 'invalid' },
      { field: 'action', issue: 'invalid' },
      { field: 'from', issue: 'invalid' },
    ]);
  });
});

describe('rango de fechas', () => {
  it.each([
    ['2026-12-31T18:30:00Z', '2026-12-31T18:30:00.000Z'],
    ['2026-12-31T18:30:00.5Z', '2026-12-31T18:30:00.500Z'],
  ])('from=%s es %s', (from, expected) => {
    expect(search({ from }).criteria.from.toISOString()).toBe(expected);
  });

  it('solo con `to`, empieza 30 días antes de ese fin', () => {
    expect(search({ to: before(100) }).criteria.from).toEqual(
      new Date(before(130)),
    );
  });

  it('`from` tiene que ser anterior a `to`, también al de por defecto', () => {
    const invalid = [{ field: 'from', issue: 'invalid' }];
    expect(issues({ from: before(1), to: before(1) })).toEqual(invalid);
    expect(issues({ from: before(1), to: before(2) })).toEqual(invalid);
    expect(issues({ from: before(0) })).toEqual(invalid);
    expect(issues({ from: before(1, 1), to: before(1) })).toEqual([]);
  });

  it('admite 366 días justos, y ni un milisegundo más', () => {
    const tooLong = [{ field: 'from', issue: 'out_of_range' }];
    expect(issues({ from: before(366) })).toEqual([]);
    expect(issues({ from: before(366, 1) })).toEqual(tooLong);
    expect(issues({ from: before(500), to: before(134) })).toEqual([]);
    expect(issues({ from: before(500, 1), to: before(134) })).toEqual(tooLong);
  });
});

describe('cursor', () => {
  const last = { occurredAt: new Date(before(3)), id: 'ev-3' };
  const cursor = encodeAuditCursor('-occurredAt', NOW, last);
  const raw = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const at = last.occurredAt.toISOString();

  it('lleva la posición y conserva el rango por defecto entre páginas', () => {
    const later = new Date(NOW.getTime() + 60_000);
    expect(parseSearchAudit({ cursor }, later)).toEqual({
      ...search(),
      after: last,
    });
    // 366 días justos siguen valiendo en la página siguiente.
    const from = before(366);
    expect(parseSearchAudit({ cursor, from }, later).criteria.to).toEqual(NOW);
  });

  it('un `to` explícito manda sobre el del cursor', () => {
    const to = before(2);
    expect(search({ cursor, to }).criteria.to).toEqual(new Date(to));
  });

  // El fin del rango sale del cursor: el límite se comprueba igual (§13.2).
  describe('con un rango inválido', () => {
    const ending = (to: string) =>
      encodeAuditCursor('-occurredAt', new Date(to), last);
    const invalid = [{ field: 'from', issue: 'invalid' }];
    const tooLong = [{ field: 'from', issue: 'out_of_range' }];

    it.each<[string, Record<string, string>, object[]]>([
      [
        'fin del cursor a más de 366 días de `from`',
        { cursor: ending(before(-300)), from: before(66, 1) },
        tooLong,
      ],
      [
        'fin del cursor a 366 días justos',
        { cursor: ending(before(-300)), from: before(66) },
        [],
      ],
      [
        'fin del cursor anterior a `from`',
        { cursor: ending(before(10)), from: before(9) },
        invalid,
      ],
      [
        'fin del cursor igual a `from`',
        { cursor: ending(before(10)), from: before(10) },
        invalid,
      ],
      [
        '`from` y `to` explícitos a más de 366 días',
        { cursor, from: before(367), to: before(0) },
        tooLong,
      ],
      [
        '`from` explícito posterior a `to`',
        { cursor, from: before(1), to: before(2) },
        invalid,
      ],
    ])('%s', (_label, query, expected) => {
      expect(issuesOf(() => search(query))).toEqual(expected);
    });
  });

  it.each<[string, unknown]>([
    ['de otro sort', encodeAuditCursor('occurredAt', NOW, last)],
    ['vacío', ''],
    ['que no es base64 de un JSON', '%%%'],
    ['que no es una lista', raw({ id: 'ev-3' })],
    ['corto', raw(['-occurredAt', at, 'ev-3'])],
    ['largo', raw(['-occurredAt', at, at, 'ev-3', 'tenant-b'])],
    ['con fin inválido', raw(['-occurredAt', 'x', at, 'ev-3'])],
    ['con fecha inválida', raw(['-occurredAt', at, '2026-12-31', 'ev-3'])],
    ['con una fecha que no es texto', raw(['-occurredAt', at, 5, 'ev-3'])],
    ['con id vacío', raw(['-occurredAt', at, at, ''])],
    ['con id que no es texto', raw(['-occurredAt', at, at, { $gt: '' }])],
    ['con caracteres de control', raw(['-occurredAt', at, at, 'a\u0000'])],
    ['con id largo', raw(['-occurredAt', at, at, 'x'.repeat(129)])],
    ['repetido', [cursor, cursor]],
  ])('rechaza uno %s, y la exportación lo ignora', (_label, value) => {
    expect(issuesOf(() => search({ cursor: value }))).toEqual([
      { field: 'cursor', issue: 'invalid' },
    ]);
    expect(exporting({ cursor: value })).toEqual(exporting());
  });
});
