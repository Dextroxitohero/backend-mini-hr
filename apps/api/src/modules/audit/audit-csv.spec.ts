import type { AuditEvent } from '@app/audit';
import { toAuditCsv } from './audit-csv';

const HEADER =
  'occurredAt,actorType,actorId,action,resourceType,resourceId,tenantId,companyId,requestId,outcome,reason,changes';

const EVENT: AuditEvent = {
  id: 'ev-1',
  occurredAt: new Date('2027-01-01T18:30:00.000Z'),
  actor: { type: 'user', id: 'usuario-a' },
  action: 'role.permissions.update',
  resourceType: 'role',
  resourceId: 'r-1',
  tenantId: 'tenant-a',
  companyId: 'e-1',
  requestId: 'req-1',
  outcome: 'denied',
  reason: 'permission_not_held',
  changes: [
    { field: 'permissions', change: 'added' },
    { field: 'name', change: 'updated' },
  ],
};

/** Celda `resourceId`, tal como sale en el archivo. */
const cell = (resourceId: string) => {
  const line = toAuditCsv([{ ...EVENT, resourceId }]).slice(
    `\ufeff${HEADER}\r\n`.length,
  );
  const start =
    '2027-01-01T18:30:00.000Z,user,usuario-a,role.permissions.update,role,';
  const end =
    ',tenant-a,e-1,req-1,denied,permission_not_held,permissions:added;name:updated\r\n';
  expect(line.startsWith(start) && line.endsWith(end)).toBe(true);
  return line.slice(start.length, -end.length);
};

describe('CSV de auditoría (contracts/API.md §13.2)', () => {
  it('sin eventos: BOM y cabecera', () => {
    expect(toAuditCsv([])).toBe(`\ufeff${HEADER}\r\n`);
  });

  it('una línea por evento, sin su id y con los nulos vacíos', () => {
    const empty: AuditEvent = {
      ...EVENT,
      actor: { type: 'system', id: null },
      resourceId: null,
      tenantId: null,
      companyId: null,
      requestId: null,
      outcome: 'succeeded',
      reason: undefined,
      changes: [],
    };
    expect(toAuditCsv([EVENT, empty])).toBe(
      `\ufeff${HEADER}\r\n` +
        '2027-01-01T18:30:00.000Z,user,usuario-a,role.permissions.update,role,r-1,tenant-a,e-1,req-1,denied,permission_not_held,permissions:added;name:updated\r\n' +
        '2027-01-01T18:30:00.000Z,system,,role.permissions.update,role,,,,,succeeded,,\r\n',
    );
  });

  it.each(['=', '+', '-', '@', '\t', '\r'])(
    'neutraliza una celda que empieza por %j',
    (start) => {
      const expected = `'${start}1`;
      expect(cell(`${start}1`)).toBe(
        start === '\r' ? `"${expected}"` : expected,
      );
      // En medio no es una fórmula.
      expect(cell(`a${start}1`)).not.toContain("'");
    },
  );

  // Con `;` como separador de listas, la hoja de cálculo parte ahí la celda.
  it.each(['=', '+', '-', '@', '\t', '\r'])(
    'neutraliza cada tramo tras `;` que empieza por %j',
    (start) => {
      const quoted = (text: string) => (start === '\r' ? `"${text}"` : text);
      expect(cell(`a;${start}1`)).toBe(quoted(`a;'${start}1`));
      expect(cell(`${start}1;b;${start}2;;${start}3`)).toBe(
        quoted(`'${start}1;b;'${start}2;;'${start}3`),
      );
      expect(cell(`a;b${start}1`)).not.toContain("'");
    },
  );

  // `;""=1+1;`: la hoja lee un texto vacío y evalúa el resto (QA BE-12-009 M-1).
  describe.each(['=', '+', '-', '@', '\t', '\r'])(
    'comillas dobles delante de %j',
    (start) => {
      it.each([1, 2, 3, 4])('%d: el prefijo va antes de ellas', (count) => {
        const bad = `${'"'.repeat(count)}${start}1+1`;
        const escaped = `'${'""'.repeat(count)}${start}1+1`;
        expect(cell(bad)).toBe(`"${escaped}"`);
        expect(cell(`x;${bad};y`)).toBe(`"x;${escaped};y"`);
        expect(cell(`${bad};;${bad}`)).toBe(`"${escaped};;${escaped}"`);
      });

      it('no toca las que no abren la celda ni un tramo', () => {
        expect(cell(`x"${start}1`)).toBe(`"x""${start}1"`);
        expect(cell(`x;y"${start}1`)).toBe(`"x;y""${start}1"`);
        expect(cell(`"x${start}1`)).toBe(`"""x${start}1"`);
      });
    },
  );

  it.each([
    ['r-1', 'r-1'],
    ['m-1/r-1', 'm-1/r-1'],
    ['a;b;c', 'a;b;c'],
    [';;;', ';;;'],
    ['"', '""""'],
    ['"texto"', '"""texto"""'],
    ['x;"texto";y', '"x;""texto"";y"'],
    ['x;"";y', '"x;"""";y"'],
  ])('deja %j sin prefijo', (value, expected) => {
    expect(cell(value)).toBe(expected);
  });

  it('tras `;`, también entrecomilla después de neutralizar', () => {
    expect(cell('a;=HYPERLINK("x","y")')).toBe(`"a;'=HYPERLINK(""x"",""y"")"`);
  });

  it('en `changes`, neutraliza cada cambio y no toca los separadores', () => {
    const change = 'set' as const;
    const csv = toAuditCsv([
      {
        ...EVENT,
        changes: ['name', '=1', '@x'].map((field) => ({ field, change })),
      },
    ]);
    expect(csv).toMatch(/,name:set;'=1:set;'@x:set\r\n$/);
  });

  it('entrecomilla después de neutralizar', () => {
    expect(cell('=HYPERLINK("http://x","y")')).toBe(
      `"'=HYPERLINK(""http://x"",""y"")"`,
    );
    expect(cell('a,b')).toBe('"a,b"');
    expect(cell('a"b')).toBe('"a""b"');
    expect(cell('a\nb')).toBe('"a\nb"');
  });

  it('neutraliza todas las columnas de texto', () => {
    const bad = '=1';
    const csv = toAuditCsv([
      {
        ...EVENT,
        actor: { type: 'user', id: bad },
        resourceId: bad,
        tenantId: bad,
        companyId: bad,
        requestId: bad,
        reason: bad,
        changes: [{ field: bad, change: 'set' }],
      },
    ]);
    expect(csv.match(/(^|,)'=1/gm)).toHaveLength(7);
    expect(csv).not.toMatch(/(^|,)"?=/m);
  });
});
