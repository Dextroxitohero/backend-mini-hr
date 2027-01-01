import type {
  AuditRepository,
  AuditScope,
  AuditSearchQuery,
  NewAuditEvent,
} from '..';
import { InMemoryAuditRepository } from './in-memory-audit.repository';

const EVENT: NewAuditEvent = {
  actor: { type: 'user', id: 'usuario-a' },
  action: 'role.update',
  resourceType: 'role',
  resourceId: 'r-1',
  tenantId: 'tenant-a',
  requestId: 'req-1',
  outcome: 'succeeded',
};
const TENANT: AuditScope = { kind: 'tenant', tenantId: 'tenant-a' };
const at = (ms: number) => new Date(ms);
const QUERY: AuditSearchQuery = {
  from: at(0),
  to: at(1_000),
  descending: false,
  limit: 50,
};

/** Guarda cada evento con id `ev-<n>` y la fecha indicada (por defecto, `n`). */
async function seed(
  ...events: readonly (Partial<NewAuditEvent> & { at?: number })[]
) {
  let index = 0;
  const repository = new InMemoryAuditRepository(
    () => at(events[index - 1].at ?? index),
    () => `ev-${++index}`,
  );
  for (const event of events) {
    await repository.append({ ...EVENT, ...event } as NewAuditEvent);
  }
  const ids = async (
    scope: AuditScope = TENANT,
    query: Partial<AuditSearchQuery> = {},
  ) =>
    (await repository.search(scope, { ...QUERY, ...query })).map(
      ({ id }) => id,
    );
  return { repository, ids };
}

describe('InMemoryAuditRepository: solo añadir', () => {
  it('pone id, fecha y los campos que faltan, sin propiedades extra', async () => {
    const repository = new InMemoryAuditRepository(
      () => at(5),
      () => 'ev-1',
    );
    const stored = await repository.append({
      ...EVENT,
      ...{ email: 'privado' },
      changes: [{ field: 'name', change: 'updated', ...{ after: 'privado' } }],
    });
    expect(stored).toStrictEqual({
      ...EVENT,
      id: 'ev-1',
      occurredAt: at(5),
      companyId: null,
      changes: [{ field: 'name', change: 'updated' }],
    });
    const denied = await repository.append({
      ...EVENT,
      outcome: 'denied',
      reason: 'role_in_use',
    });
    expect(denied).toMatchObject({
      outcome: 'denied',
      reason: 'role_in_use',
      changes: [],
    });
  });

  it('por defecto usa la hora actual y un UUID', async () => {
    const stored = await new InMemoryAuditRepository().append(EVENT);
    expect(stored.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Math.abs(Date.now() - stored.occurredAt.getTime())).toBeLessThan(
      5_000,
    );
  });

  it('no ofrece más que append, findById y search', () => {
    const methods = (type: { prototype: object }) =>
      Object.getOwnPropertyNames(type.prototype).sort();
    expect(methods(InMemoryAuditRepository)).toEqual([
      'append',
      'constructor',
      'findById',
      'search',
    ]);
    expect(Object.keys(new InMemoryAuditRepository())).not.toContain('events');
    // Falla el typecheck si el puerto gana otro método.
    const port: Record<keyof AuditRepository, true> = {
      append: true,
      findById: true,
      search: true,
    };
    expect(Object.keys(port)).toHaveLength(3);
  });

  it('cambiar lo recibido o lo devuelto no cambia lo guardado', async () => {
    const changes = [{ field: 'name', change: 'updated' as const }];
    const actor = { type: 'user' as const, id: 'usuario-a' };
    const { repository } = await seed({ actor, changes });
    const read = () => repository.search(TENANT, QUERY);
    const before = structuredClone(await read());

    actor.id = 'otro';
    changes.push({ field: 'x', change: 'updated' });
    const [event] = await read();
    event.occurredAt.setTime(999);
    for (const mutate of [
      () => Object.assign(event, { outcome: 'denied' }),
      () => Object.assign(event.actor, { id: 'otro' }),
      () => (event.changes as unknown[]).pop(),
      () => Object.assign(event.changes[0], { field: 'otro' }),
    ]) {
      expect(mutate).toThrow();
    }
    expect(await read()).toEqual(before);
  });
});

describe('InMemoryAuditRepository: ámbito (regla 6)', () => {
  const EVENTS = [
    { companyId: 'e-1' },
    { companyId: 'e-2' },
    { companyId: null },
    { tenantId: 'tenant-b', companyId: 'e-1' },
    { tenantId: null },
  ];

  it.each<[string, AuditScope, string[]]>([
    ['tenant', TENANT, ['ev-1', 'ev-2', 'ev-3']],
    [
      'empresas: sin los eventos sin empresa ni los de otro tenant',
      { kind: 'companies', tenantId: 'tenant-a', companyIds: ['e-1'] },
      ['ev-1'],
    ],
    [
      'sin ninguna empresa',
      { kind: 'companies', tenantId: 'tenant-a', companyIds: [] },
      [],
    ],
    ['plataforma: ningún evento de tenant', { kind: 'platform' }, ['ev-5']],
  ])('%s', async (_label, scope, expected) => {
    const { ids, repository } = await seed(...EVENTS);
    expect(await ids(scope)).toEqual(expected);
    // `findById` alcanza exactamente los mismos.
    const found: string[] = [];
    for (const id of ['ev-1', 'ev-2', 'ev-3', 'ev-4', 'ev-5', 'ev-6']) {
      const event = await repository.findById(scope, id);
      if (event) found.push(event.id);
    }
    expect(found).toEqual(expected);
  });

  it.each<[string, unknown]>([
    ['desconocido', { kind: 'all', tenantId: 'tenant-a' }],
    ['tenant sin id', { kind: 'tenant' }],
    ['tenant null', { kind: 'tenant', tenantId: null }],
    ['empresas sin tenant', { kind: 'companies', companyIds: ['e-1'] }],
  ])('un ámbito inválido es un error: %s', async (_label, scope) => {
    const { repository } = await seed(...EVENTS);
    expect(() => repository.search(scope as AuditScope, QUERY)).toThrow(
      TypeError,
    );
    expect(() => repository.findById(scope as AuditScope, 'ev-1')).toThrow(
      TypeError,
    );
  });
});

describe('InMemoryAuditRepository: búsqueda (§13.2)', () => {
  it.each<[string, Partial<AuditSearchQuery>]>([
    ['actorId', { actorId: 'usuario-b' }],
    ['resourceType', { resourceType: 'role-assignment' }],
    ['resourceId', { resourceId: 'r-2' }],
    ['action', { action: 'role.delete' }],
    ['outcome', { outcome: 'denied' }],
    ['requestId', { requestId: 'req-2' }],
  ])('filtra por %s', async (_label, filter) => {
    const { ids } = await seed(
      {},
      {
        actor: { type: 'user', id: 'usuario-b' },
        resourceType: 'role-assignment',
        resourceId: 'r-2',
        action: 'role.delete',
        requestId: 'req-2',
        outcome: 'denied',
        reason: 'role_in_use',
      },
    );
    expect(await ids(TENANT, filter)).toEqual(['ev-2']);
    expect(await ids(TENANT, { ...filter, resourceId: 'otro' })).toEqual([]);
  });

  it('incluye `from` y excluye `to`', async () => {
    const { ids } = await seed({ at: 9 }, { at: 10 }, { at: 19 }, { at: 20 });
    expect(await ids(TENANT, { from: at(10), to: at(20) })).toEqual([
      'ev-2',
      'ev-3',
    ]);
  });

  it.each([false, true])(
    'pagina sin saltar ni repetir con fechas iguales (descending: %s)',
    async (descending) => {
      const { repository } = await seed(
        { at: 7 },
        { at: 5 },
        { at: 5 },
        { at: 5 },
        { at: 1 },
      );
      const ascending = ['ev-5', 'ev-2', 'ev-3', 'ev-4', 'ev-1'];
      const seen: string[] = [];
      let after: AuditSearchQuery['after'];
      for (let page = 0; page < 3; page++) {
        const events = await repository.search(TENANT, {
          ...QUERY,
          descending,
          limit: 2,
          after,
        });
        seen.push(...events.map(({ id }) => id));
        after = events.at(-1);
      }
      expect(seen).toEqual(descending ? ascending.reverse() : ascending);
    },
  );
});
