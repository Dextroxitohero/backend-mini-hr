import { Logger } from '@nestjs/common';
import { JsonLogger, RequestContext } from '@app/common';
import {
  AUDIT_ACTIONS,
  AUDIT_RESOURCE_TYPES,
  LogAuditSink,
  recordAudit,
} from '.';
import type { AuditAttempt, AuditSink, NewAuditEvent } from '.';
import * as publicApi from '.';

const ATTEMPT: AuditAttempt = {
  actor: { type: 'user', id: 'usuario-a' },
  action: 'role.update',
  resourceType: 'role',
  resourceId: 'r-1',
  tenantId: 'tenant-a',
};
/** Valores que nunca deben salir, se pongan donde se pongan. */
const SECRET = 'valor-privado';
const LEAKS = { before: SECRET, after: SECRET, value: SECRET, email: SECRET };

let logged: jest.SpyInstance;
beforeEach(() => {
  logged = jest.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

/** Líneas JSON que `run` deja en el log, con el `JsonLogger` de runtime. */
function auditLines(run: () => void): Record<string, unknown>[] {
  const lines: string[] = [];
  const json = new JsonLogger({
    service: 'api',
    write: (line) => lines.push(line),
    now: () => new Date(0),
  });
  for (const level of ['log', 'warn'] as const) {
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((...args: unknown[]) => json[level](args[0]));
  }
  RequestContext.run({ requestId: 'req-1' }, run);
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Registra `attempt` y devuelve lo que llegó al sink. */
function record(attempt: unknown, reason?: unknown): NewAuditEvent[] {
  const sink = { record: jest.fn().mockResolvedValue(undefined) };
  RequestContext.run({ requestId: 'req-1' }, () =>
    recordAudit(sink, attempt as AuditAttempt, reason as string | undefined),
  );
  return sink.record.mock.calls.map(([event]: [NewAuditEvent]) => event);
}

describe('recordAudit: evento (BE-12-001)', () => {
  it('sin motivo es succeeded y con motivo, denied', () => {
    expect(record(ATTEMPT)).toStrictEqual([
      { ...ATTEMPT, requestId: 'req-1', outcome: 'succeeded' },
    ]);
    expect(record(ATTEMPT, 'role_in_use')).toStrictEqual([
      {
        ...ATTEMPT,
        requestId: 'req-1',
        outcome: 'denied',
        reason: 'role_in_use',
      },
    ]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('toma el requestId de RequestContext, no del llamador', () => {
    const sink = { record: jest.fn().mockResolvedValue(undefined) };
    const forged = { ...ATTEMPT, requestId: 'falso' };
    recordAudit(sink, forged);
    RequestContext.run({ requestId: 'req-2' }, () => recordAudit(sink, forged));
    RequestContext.run({ requestId: 'con espacio\n' }, () =>
      recordAudit(sink, forged),
    );
    const calls = sink.record.mock.calls as [NewAuditEvent][];
    expect(calls.map(([event]) => event.requestId)).toEqual([
      null,
      'req-2',
      null,
    ]);
  });

  it('admite plataforma, sistema y actor desconocido', () => {
    const attempts = [
      { ...ATTEMPT, actor: { type: 'platform', id: 'p-1' }, tenantId: null },
      { ...ATTEMPT, actor: { type: 'system', id: null }, companyId: null },
      { ...ATTEMPT, companyId: 'e-1' },
    ];
    for (const attempt of attempts) {
      expect(record(attempt)).toEqual([
        { ...attempt, requestId: 'req-1', outcome: 'succeeded' },
      ]);
    }
    expect(logged).not.toHaveBeenCalled();
  });
});

describe('recordAudit: ningún valor sale (regla 2)', () => {
  it('el tipo no tiene dónde poner un valor', () => {
    const attempt: AuditAttempt = {
      ...ATTEMPT,
      // @ts-expect-error `AuditChange` solo tiene `field` y `change`.
      changes: [{ field: 'name', change: 'updated', after: SECRET }],
    };
    expect(attempt).toBeDefined();
  });

  it('descarta las propiedades extra del evento, del actor y de cada cambio', () => {
    const attempt = {
      ...ATTEMPT,
      ...LEAKS,
      id: SECRET,
      occurredAt: SECRET,
      outcome: SECRET,
      reason: SECRET,
      actor: { ...ATTEMPT.actor, ...LEAKS },
      changes: [{ field: 'name', change: 'updated', ...LEAKS }],
    };
    expect(record(attempt)).toStrictEqual([
      {
        ...ATTEMPT,
        changes: [{ field: 'name', change: 'updated' }],
        requestId: 'req-1',
        outcome: 'succeeded',
      },
    ]);
  });

  it.each(['log', 'warn'] as const)(
    'LogAuditSink escribe solo los campos del evento (%s)',
    async (level) => {
      const lines: string[] = [];
      const json = new JsonLogger({
        service: 'api',
        write: (line) => lines.push(line),
        now: () => new Date(0),
      });
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => json[level](args[0]));
      // Directo al sink, sin el filtro de `recordAudit`.
      await new LogAuditSink().record({
        ...ATTEMPT,
        ...LEAKS,
        actor: { ...ATTEMPT.actor, ...LEAKS },
        companyId: 'e-1',
        changes: [{ field: 'password', change: 'set', ...LEAKS }],
        requestId: 'req-1',
        ...(level === 'warn'
          ? { outcome: 'denied', reason: 'role_in_use' }
          : { outcome: 'succeeded' }),
      });

      expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
        {
          time: '1970-01-01T00:00:00.000Z',
          level: level === 'warn' ? 'warn' : 'info',
          service: 'api',
          msg: 'audit event',
          actorType: 'user',
          actorId: 'usuario-a',
          action: 'role.update',
          resourceType: 'role',
          resourceId: 'r-1',
          tenantId: 'tenant-a',
          companyId: 'e-1',
          requestId: 'req-1',
          changes: [{ field: 'password', change: 'set' }],
          ...(level === 'warn'
            ? { outcome: 'denied', reason: 'role_in_use' }
            : { outcome: 'succeeded' }),
        },
      ]);
    },
  );
});

describe.each(AUDIT_ACTIONS)('matriz del registro: %s', (action) => {
  const resourceType = action.split('.')[0];
  const attempt = {
    ...ATTEMPT,
    action,
    resourceType,
    companyId: 'e-1',
    changes: [
      { field: 'password', change: 'updated', ...LEAKS },
      { field: 'curp', change: 'unset', ...LEAKS },
    ],
  };
  const changes = [
    { field: 'password', change: 'updated' },
    { field: 'curp', change: 'unset' },
  ];

  it.each([
    ['succeeded', undefined],
    ['denied', 'permission_missing'],
  ] as const)(
    '%s (reason: %s): evento, requestId y una línea sin valores',
    (outcome, reason) => {
      const expected = {
        action,
        resourceType,
        resourceId: 'r-1',
        tenantId: 'tenant-a',
        companyId: 'e-1',
        requestId: 'req-1',
        changes,
        outcome,
        ...(reason && { reason }),
      };
      expect(record(attempt, reason)).toStrictEqual([
        { ...expected, actor: ATTEMPT.actor },
      ]);

      const lines = auditLines(() =>
        recordAudit(new LogAuditSink(), attempt as AuditAttempt, reason),
      );
      expect(lines).toEqual([
        {
          ...expected,
          // El del contexto, que pone el logger: el del evento es el mismo.
          _requestId: 'req-1',
          time: '1970-01-01T00:00:00.000Z',
          level: outcome === 'denied' ? 'warn' : 'info',
          service: 'api',
          msg: 'audit event',
          actorType: 'user',
          actorId: 'usuario-a',
        },
      ]);
      expect(JSON.stringify(lines)).not.toContain(SECRET);
      expect(logged).not.toHaveBeenCalled();
    },
  );
});

describe('recordAudit: redacción del log (regla 10)', () => {
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzaW50In0.c2ludGV0aWNv';

  // Un id opaco es texto libre: si es una credencial, el log no la muestra.
  it.each([
    ['actor.id', { actor: { type: 'user', id: JWT } }, 'actorId'],
    ['resourceId', { resourceId: `Bearer ${JWT}` }, 'resourceId'],
    ['companyId', { companyId: JWT }, 'companyId'],
    ['tenantId', { tenantId: JWT }, 'tenantId'],
  ])('%s con forma de credencial sale redactado', (_label, ids, name) => {
    const [line] = auditLines(() =>
      recordAudit(new LogAuditSink(), {
        ...ATTEMPT,
        ...ids,
      } as AuditAttempt),
    );
    expect(line[name]).toContain('[REDACTED]');
    expect(JSON.stringify(line)).not.toContain('eyJ');
    expect(line).toMatchObject({ action: 'role.update', requestId: 'req-1' });
  });
});

describe('recordAudit: cambios', () => {
  it.each([
    'permissions',
    'firstName',
    'address.city',
    'password-recovery/email',
    'a'.repeat(64),
  ])('admite el campo %s', (field) => {
    const changes = (
      ['set', 'unset', 'updated', 'added', 'removed'] as const
    ).map((change) => ({ field, change }));
    expect(record({ ...ATTEMPT, changes })[0].changes).toEqual(changes);
    expect(logged).not.toHaveBeenCalled();
  });

  it('admite 100 cambios y una lista vacía', () => {
    const changes = Array(100).fill({ field: 'name', change: 'updated' });
    expect(record({ ...ATTEMPT, changes })[0].changes).toHaveLength(100);
    expect(record({ ...ATTEMPT, changes: [] })[0].changes).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });

  const ok = { field: 'name', change: 'updated' };
  it.each<[string, unknown]>([
    ['no es una lista', SECRET],
    ['null', null],
    ['101 elementos', Array(101).fill(ok)],
    ['hueco', [ok, , ok]], // eslint-disable-line no-sparse-arrays
    ['elemento null', [null]],
    ['elemento que no es un objeto', [SECRET]],
    ['campo ausente', [{ change: 'set' }]],
    ['campo vacío', [{ ...ok, field: '' }]],
    ['campo que no es texto', [{ ...ok, field: [SECRET] }]],
    ['campo de 65 caracteres', [{ ...ok, field: 'a'.repeat(65) }]],
    ['salto de línea', [{ ...ok, field: 'name\n' }]],
    ['NUL', [{ ...ok, field: 'na\u0000me' }]],
    ['espacio', [{ ...ok, field: 'valor privado' }]],
    ['correo', [{ ...ok, field: 'ana@example.test' }]],
    ['número', [{ ...ok, field: '12345678901' }]],
    ['CURP', [{ ...ok, field: 'GODE561231HDFRRL09' }]],
    ['separador final', [{ ...ok, field: 'name.' }]],
    ['cambio fuera del catálogo', [{ ...ok, change: 'replaced' }]],
    ['uno inválido entre válidos', [ok, { ...ok, change: SECRET }]],
  ])('%s: registra el evento sin cambios y avisa', (_label, changes) => {
    expect(record({ ...ATTEMPT, changes })).toStrictEqual([
      { ...ATTEMPT, changes: [], requestId: 'req-1', outcome: 'succeeded' },
    ]);
    // Igualdad exacta: el aviso no lleva lo rechazado.
    expect(logged.mock.calls).toEqual([
      [
        {
          msg: 'audit event incomplete',
          action: 'role.update',
          discarded: ['changes'],
        },
      ],
    ]);
  });
});

describe('recordAudit: datos inválidos', () => {
  it.each<[string, object, unknown, string]>([
    ['acción', { action: 'role.explode' }, undefined, 'action'],
    ['acción heredada', { action: 'toString' }, undefined, 'action'],
    ['recurso', { resourceType: SECRET }, undefined, 'resourceType'],
    ['tipo de actor', { actor: { type: 'admin' } }, undefined, 'actor'],
    ['sin actor', { actor: undefined }, undefined, 'actor'],
    ['tenant ausente', { tenantId: undefined }, undefined, 'tenantId'],
    ['tenant vacío', { tenantId: '' }, undefined, 'tenantId'],
    ['tenant con NUL', { tenantId: 'a\u0000' }, undefined, 'tenantId'],
    ['motivo vacío', {}, '', 'reason'],
    ['motivo null', {}, null, 'reason'],
    ['motivo en texto libre', {}, 'El valor privado', 'reason'],
    ['motivo en mayúsculas', {}, 'ROLE_IN_USE', 'reason'],
    ['motivo con una mayúscula', {}, 'role_In_use', 'reason'],
    ['motivo que no es texto', {}, ['role_in_use'], 'reason'],
    ['motivo con salto final', {}, 'role_in_use\n', 'reason'],
    ['motivo seguido de texto', {}, 'role_in_use valor privado', 'reason'],
    ['motivo de 65 caracteres', {}, 'a'.repeat(65), 'reason'],
  ])('%s: no registra el evento y avisa', (_label, change, reason, field) => {
    expect(record({ ...ATTEMPT, ...change }, reason)).toEqual([]);
    expect(logged.mock.calls).toEqual([
      [{ msg: 'audit event rejected', field }],
    ]);
  });

  it.each<[string, object, object, string]>([
    [
      'actor.id',
      { actor: { type: 'user', id: 'x'.repeat(129) } },
      { actor: { type: 'user', id: null } },
      'actor.id',
    ],
    [
      'resourceId',
      { resourceId: { SECRET } },
      { resourceId: null },
      'resourceId',
    ],
    ['companyId', { companyId: 'e\n1' }, { companyId: null }, 'companyId'],
  ])('%s: queda en null y avisa', (_label, change, expected, field) => {
    expect(record({ ...ATTEMPT, ...change })).toEqual([
      { ...ATTEMPT, ...expected, requestId: 'req-1', outcome: 'succeeded' },
    ]);
    expect(logged.mock.calls).toEqual([
      [
        {
          msg: 'audit event incomplete',
          action: 'role.update',
          discarded: [field],
        },
      ],
    ]);
  });

  it('admite un motivo de 64 caracteres', () => {
    const reason = 'a'.repeat(64);
    expect(record(ATTEMPT, reason)).toEqual([
      { ...ATTEMPT, requestId: 'req-1', outcome: 'denied', reason },
    ]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('resourceId: admite 257 caracteres (dos ids de 128) y no 258', () => {
    const resourceId = `${'m'.repeat(128)}/${'r'.repeat(128)}`;
    expect(resourceId).toHaveLength(257);
    expect(record({ ...ATTEMPT, resourceId })[0].resourceId).toBe(resourceId);
    expect(logged).not.toHaveBeenCalled();

    const tooLong = `${resourceId}r`;
    expect(record({ ...ATTEMPT, resourceId: tooLong })[0].resourceId).toBe(
      null,
    );
    expect(logged).toHaveBeenCalledTimes(1);
  });

  // Cada emoji es un code point y dos unidades UTF-16 (§11.4).
  it.each<[string, number, (id: string) => object]>([
    ['actor.id', 128, (id) => ({ actor: { type: 'user', id } })],
    ['companyId', 128, (companyId) => ({ companyId })],
    ['resourceId', 257, (resourceId) => ({ resourceId })],
  ])('%s: hasta %d code points', (field, max, withId) => {
    // Tono de piel, secuencia ZWJ y marca combinante: un solo grafema con varios
    // code points.
    const composed = ['👍🏽', '👩‍💻', 'e\u0301'].map((grapheme) => {
      const size = [...grapheme].length;
      return grapheme.repeat(Math.floor(max / size)) + 'x'.repeat(max % size);
    });
    for (const id of ['😀'.repeat(max), ...composed]) {
      const longest = withId(id);
      expect(record({ ...ATTEMPT, ...longest })).toMatchObject([longest]);
    }
    expect(logged).not.toHaveBeenCalled();

    for (const tooLong of [
      '😀'.repeat(max + 1),
      'x'.repeat(max + 1),
      ...composed.map((id) => `${id}x`),
    ]) {
      expect(record({ ...ATTEMPT, ...withId(tooLong) })).toMatchObject([
        withId(null as unknown as string),
      ]);
      expect(logged).toHaveBeenLastCalledWith(
        expect.objectContaining({ discarded: [field] }),
      );
    }
  });

  it('sin intento, o con uno que falla al leerlo, tampoco lanza', () => {
    const broken = {
      get actor(): never {
        throw new Error(SECRET);
      },
    };
    expect(record(undefined)).toEqual([]);
    expect(record(broken)).toEqual([]);
    expect(logged.mock.calls).toEqual(
      Array(2).fill([{ msg: 'audit event rejected' }]),
    );
  });
});

describe('recordAudit: fallos del sink (regla 4)', () => {
  const failure = {
    msg: 'audit sink failed',
    action: 'role.update',
    reason: 'role_in_use',
  };
  it.each<[string, AuditSink['record'], object[]]>([
    [
      'rechaza',
      () => Promise.reject(new TypeError(SECRET)),
      [{ ...failure, errorName: 'TypeError' }],
    ],
    [
      'lanza',
      () => {
        throw new RangeError(SECRET);
      },
      [{ ...failure, errorName: 'RangeError' }],
    ],
    [
      'rechaza con algo que no es un Error',
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      () => Promise.reject(SECRET),
      [{ ...failure, errorName: 'string' }],
    ],
    ['no responde nunca', () => new Promise(() => {}), []],
  ])('%s: no lanza ni espera', async (_label, fail, entries) => {
    expect(recordAudit({ record: fail }, ATTEMPT, 'role_in_use')).toBe(
      undefined,
    );
    await new Promise(setImmediate);
    expect(logged.mock.calls).toEqual(entries.map((entry) => [entry]));
  });

  it.each<[string, unknown, string]>([
    ['un identificador', 'P2002_Error', 'P2002_Error'],
    ['64 caracteres', 'E'.repeat(64), 'E'.repeat(64)],
    ['65 caracteres', 'E'.repeat(65), 'Error'],
    ['vacío', '', 'Error'],
    ['texto libre', `TypeError ${SECRET}`, 'Error'],
    ['salto final', 'TypeError\n', 'Error'],
    ['correo', 'ana@example.test', 'Error'],
    ['cifra inicial', '12345678901', 'Error'],
    ['no es texto', ['TypeError'], 'Error'],
  ])('errorName, %s', async (_label, name, errorName) => {
    const error = Object.assign(new Error(SECRET), { name });
    recordAudit(
      { record: () => Promise.reject(error) },
      ATTEMPT,
      'role_in_use',
    );
    await new Promise(setImmediate);
    expect(logged.mock.calls).toEqual([[{ ...failure, errorName }]]);
  });

  it('tampoco lanza si además falla el log', async () => {
    logged.mockImplementation(() => {
      throw new Error('log caído');
    });
    const unhandled = jest.fn();
    process.once('unhandledRejection', unhandled);
    for (const attempt of [ATTEMPT, { ...ATTEMPT, tenantId: '' }]) {
      recordAudit({ record: () => Promise.reject(new Error()) }, attempt);
    }
    await new Promise(setImmediate);
    process.removeListener('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledTimes(2);
  });
});

describe('catálogo cerrado (regla 3)', () => {
  it('son exactamente las acciones y los recursos de contracts/API.md §13.1', () => {
    expect(AUDIT_ACTIONS).toEqual([
      'role.create',
      'role.update',
      'role.delete',
      'role.permissions.update',
      'role-assignment.create',
      'role-assignment.delete',
      'notification-message.retry',
      'notification-preference.update',
      'audit-export.create',
    ]);
    expect(AUDIT_RESOURCE_TYPES).toEqual([
      'role',
      'role-assignment',
      'notification-message',
      'notification-preference',
      'audit-export',
    ]);
  });

  it('cada acción es <recurso>.<verbo> y no se puede ampliar en ejecución', () => {
    for (const action of AUDIT_ACTIONS) {
      const [resource, ...rest] = action.split('.');
      expect(AUDIT_RESOURCE_TYPES).toContain(resource);
      expect(['create', 'update', 'delete', 'retry']).toContain(rest.at(-1));
    }
    for (const list of [AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES]) {
      expect(() => (list as unknown as string[]).push('x.create')).toThrow(
        TypeError,
      );
    }
  });
});

it('el índice no exporta el adaptador en memoria', () => {
  expect(Object.keys(publicApi).filter((name) => /memory/i.test(name))).toEqual(
    [],
  );
});
