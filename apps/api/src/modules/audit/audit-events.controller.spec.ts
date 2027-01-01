import { Logger } from '@nestjs/common';
import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OperationObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import {
  AUDIT_ACTIONS,
  AuditRepository,
  AuditSink,
  LogAuditSink,
} from '@app/audit';
import type {
  AuditEvent,
  AuditScope,
  AuditSearchQuery,
  NewAuditEvent,
} from '@app/audit';
import { InMemoryAuditRepository } from '@app/audit/testing/in-memory-audit.repository';
import { AUTHORIZATION_CONTEXT_PROVIDER, PermissionCatalog } from '@app/authz';
import { configureHttpApp } from '../../http-app';
import { buildOpenApiDocument } from '../../openapi';
import { RbacModule } from '../rbac';
import { AuditModule } from './audit.module';
import { AUDIT_PERMISSIONS } from './audit.permissions';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};
/** Ayer: dentro de los 30 días por defecto. */
const BASE = Date.now() - 86_400_000;
const iso = (offset: number) => new Date(BASE + offset).toISOString();

type Seed = Partial<NewAuditEvent> & { readonly at?: number };

/** Delega en el adaptador de la librería; puede fingir que no filtra. */
class TestRepository extends AuditRepository {
  private inner!: InMemoryAuditRepository;
  private at = 0;
  private count = 0;
  /** Eventos que devuelve un adaptador defectuoso, sin mirar el ámbito. */
  leak: readonly AuditEvent[] | undefined;
  readonly scopes: AuditScope[] = [];
  readonly queries: AuditSearchQuery[] = [];

  reset(): void {
    this.count = 0;
    this.leak = undefined;
    this.scopes.length = 0;
    this.queries.length = 0;
    this.inner = new InMemoryAuditRepository(
      () => new Date(BASE + this.at),
      () => `ev-${++this.count}`,
    );
  }

  /** Guarda cada evento con id `ev-<n>`, `n` ms después de `BASE`. */
  async seed(...events: readonly Seed[]): Promise<AuditEvent[]> {
    const stored: AuditEvent[] = [];
    for (const { at = this.count + 1, ...event } of events) {
      this.at = at;
      stored.push(
        await this.inner.append({
          actor: { type: 'user', id: 'usuario-a' },
          action: 'role.update',
          resourceType: 'role',
          resourceId: 'r-1',
          tenantId: 'tenant-a',
          requestId: 'req-1',
          outcome: 'succeeded',
          ...event,
        } as NewAuditEvent),
      );
    }
    return stored;
  }

  append = (event: NewAuditEvent) => this.inner.append(event);

  findById(scope: AuditScope, eventId: string) {
    this.scopes.push(scope);
    return this.leak
      ? Promise.resolve(this.leak[0])
      : this.inner.findById(scope, eventId);
  }

  search(scope: AuditScope, query: AuditSearchQuery) {
    this.scopes.push(scope);
    this.queries.push(query);
    return this.leak
      ? Promise.resolve(this.leak)
      : this.inner.search(scope, query);
  }
}

const store = new TestRepository();
const record = jest.fn<Promise<void>, [NewAuditEvent]>();

const ALL = ['audit:read', 'audit:export'];
const PLATFORM_ALL = ['platform-audit:read', 'platform-audit:export'];
/** `null`: sin sesión. */
let context: unknown;
const actor = (overrides: object = {}) => ({
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions: ALL,
  ...overrides,
});
const restricted = (...companyIds: string[]) =>
  actor({ companyAccess: { kind: 'restricted', companyIds } });
const platform = (permissions = PLATFORM_ALL) =>
  actor({
    userId: 'admin-p',
    scope: 'platform',
    tenantId: null,
    permissions,
  });

/** Con `persistence: false`, los puertos son los de runtime. */
async function start({ persistence }: { persistence: boolean }) {
  const builder = Test.createTestingModule({
    imports: [
      RbacModule.forRoot({ permissions: [AUDIT_PERMISSIONS] }),
      AuditModule,
    ],
  })
    .overrideProvider(AUTHORIZATION_CONTEXT_PROVIDER)
    .useValue({ getContext: () => Promise.resolve(context) });
  if (persistence) {
    builder.overrideProvider(AuditRepository).useValue(store);
  }
  builder.overrideProvider(AuditSink).useValue({ record });
  const app = (
    await builder.compile()
  ).createNestApplication<NestExpressApplication>({ logger: false });
  configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api/v1/audit-events`;

  const send = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${base}${path}`, init);
    expect(res.headers.get('cache-control')).toBe('no-store');
    // `text()` quitaría el BOM.
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    const type = res.headers.get('content-type') ?? '';
    const body = (type.includes('json') ? JSON.parse(text) : {}) as {
      error?: { code: string; details?: object[] };
      items?: { id: string }[];
      page?: { limit: number; nextCursor: string | null; hasMore: boolean };
    };
    return {
      status: res.status,
      code: body.error?.code,
      details: body.error?.details,
      ids: body.items?.map(({ id }) => id),
      /** `resourceId` de cada fila del CSV. */
      rows: text
        .split('\r\n')
        .slice(1, -1)
        .map((line) => line.split(',')[5]),
      body,
      text,
      type,
      disposition: res.headers.get('content-disposition'),
      requestId: res.headers.get('x-request-id'),
    };
  };
  const query = (params: Record<string, string>) => {
    const text = new URLSearchParams(params).toString();
    return text && `?${text}`;
  };
  return {
    app,
    list: (params: Record<string, string> = {}, init?: RequestInit) =>
      send(query(params), init),
    get: (eventId: string, init?: RequestInit) => send(`/${eventId}`, init),
    export: (params: Record<string, string> = {}, init?: RequestInit) =>
      send(`/export${query(params)}`, init),
  };
}
type Api = Awaited<ReturnType<typeof start>>;

const NOT_FOUND = { status: 404, code: 'NOT_FOUND' };
const FORBIDDEN = { status: 403, code: 'FORBIDDEN' };

describe('/audit-events (contracts/API.md §13)', () => {
  let api: Api;
  let runtime: Api;

  beforeAll(async () => {
    Logger.overrideLogger(false);
    api = await start({ persistence: true });
    runtime = await start({ persistence: false });
  });
  afterAll(async () => {
    await api.app.close();
    await runtime.app.close();
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });
  beforeEach(() => {
    store.reset();
    record.mockReset().mockResolvedValue();
    context = actor();
  });

  const everyRoute = (target: Api, init?: RequestInit) =>
    Promise.all([
      target.list({}, init),
      target.get('ev-1', init),
      target.export({}, init),
    ]);

  describe('respuesta', () => {
    it('exactamente los campos del contrato, con `reason` solo si se denegó', async () => {
      const changes = [{ field: 'permissions', change: 'added' as const }];
      await store.seed(
        { companyId: 'e-1', changes },
        { outcome: 'denied', reason: 'permission_not_held' },
      );
      const common = {
        actor: { type: 'user', id: 'usuario-a' },
        action: 'role.update',
        resourceType: 'role',
        resourceId: 'r-1',
        tenantId: 'tenant-a',
        requestId: 'req-1',
      };
      const first = {
        ...common,
        id: 'ev-1',
        occurredAt: iso(1),
        companyId: 'e-1',
        outcome: 'succeeded',
        changes,
      };
      const second = {
        ...common,
        id: 'ev-2',
        occurredAt: iso(2),
        companyId: null,
        outcome: 'denied',
        reason: 'permission_not_held',
        changes: [],
      };
      expect((await api.list()).body).toStrictEqual({
        items: [second, first],
        page: { limit: 20, nextCursor: null, hasMore: false },
      });
      expect((await api.get('ev-1')).body).toStrictEqual(first);
      expect((await api.get('ev-2')).body).toStrictEqual(second);
    });

    it('no sale ninguna propiedad extra de lo guardado', async () => {
      const [event] = await store.seed({});
      const secret = 'valor-privado';
      store.leak = [
        {
          ...event,
          actor: { ...event.actor, ...{ email: secret } },
          changes: [{ field: 'x', change: 'set', ...{ after: secret } }],
          ...{ context: secret },
        },
      ];
      for (const { status, text } of await everyRoute(api)) {
        expect(status).toBe(200);
        expect(text).not.toContain(secret);
      }
    });

    it('el detalle no depende del rango por defecto', async () => {
      await store.seed({ at: -100 * 86_400_000 });
      expect((await api.list()).ids).toEqual([]);
      expect((await api.get('ev-1')).status).toBe(200);
    });
  });

  describe('ámbito (regla 6)', () => {
    const EVENTS: Seed[] = [
      { companyId: 'e-1' },
      { companyId: 'e-2' },
      { companyId: null },
      { tenantId: 'tenant-b', companyId: 'e-1' },
      { tenantId: null },
    ].map((event, index) => ({ ...event, resourceId: `r-${index + 1}` }));
    const FILTERS = {
      actorId: 'usuario-a',
      resourceType: 'role',
      action: 'role.update',
      outcome: 'succeeded',
      requestId: 'req-1',
      from: iso(-1_000),
      to: iso(1_000),
    };
    const FILTER_SETS: Record<string, string>[] = [
      {},
      ...Object.entries(FILTERS).map(([name, value]) => ({ [name]: value })),
      FILTERS,
      // Lo que diga el cliente sobre el ámbito no cuenta.
      { tenantId: 'tenant-b', companyId: 'e-2', scope: 'platform' },
    ];

    it.each<[string, () => object, number[], AuditScope]>([
      [
        'tenant: todo el suyo y nada más',
        () => actor(),
        [1, 2, 3],
        { kind: 'tenant', tenantId: 'tenant-a' },
      ],
      [
        'una empresa: sin los eventos sin empresa',
        () => restricted('e-1'),
        [1],
        { kind: 'companies', tenantId: 'tenant-a', companyIds: ['e-1'] },
      ],
      [
        'varias empresas',
        () => restricted('e-2', 'e-1'),
        [1, 2],
        {
          kind: 'companies',
          tenantId: 'tenant-a',
          companyIds: ['e-2', 'e-1'],
        },
      ],
      [
        'plataforma: ningún evento de tenant',
        () => platform(),
        [5],
        { kind: 'platform' },
      ],
    ])('%s, con cualquier filtro', async (_label, who, visible, scope) => {
      await store.seed(...EVENTS);
      context = who();
      const newestFirst = [...visible].reverse();
      for (const filters of FILTER_SETS) {
        expect((await api.list(filters)).ids).toEqual(
          newestFirst.map((n) => `ev-${n}`),
        );
        expect((await api.export(filters)).rows).toEqual(
          newestFirst.map((n) => `r-${n}`),
        );
      }
      for (const n of [1, 2, 3, 4, 5]) {
        const res = await api.get(`ev-${n}`);
        expect(res.status).toBe(visible.includes(n) ? 200 : 404);
        // Filtrar por un recurso ajeno tampoco lo muestra.
        expect((await api.list({ resourceId: `r-${n}` })).ids).toEqual(
          visible.includes(n) ? [`ev-${n}`] : [],
        );
      }
      for (const used of store.scopes) expect(used).toEqual(scope);
    });

    it('fuera de ámbito responde igual que si no existiera', async () => {
      await store.seed({ tenantId: 'tenant-b' });
      const anyId = { requestId: expect.any(String) as string };
      const { error: foreign } = (await api.get('ev-1')).body;
      const { error: missing } = (await api.get('ev-9')).body;
      expect(foreign?.code).toBe('NOT_FOUND');
      expect(foreign).toEqual({ ...missing, ...anyId });
    });

    it.each<[string, Seed, () => object]>([
      ['otro tenant', { tenantId: 'tenant-b' }, () => actor()],
      ['plataforma desde un tenant', { tenantId: null }, () => actor()],
      ['un tenant desde plataforma', {}, () => platform()],
      ['otra empresa', { companyId: 'e-2' }, () => restricted('e-1')],
      ['sin empresa', { companyId: null }, () => restricted('e-1')],
    ])(
      '404 en las tres rutas si el adaptador no filtra: %s',
      async (_label, seed, who) => {
        store.leak = await store.seed(seed);
        context = who();
        for (const res of await everyRoute(api)) {
          expect(res).toMatchObject(NOT_FOUND);
        }
        expect(record).not.toHaveBeenCalled();
      },
    );

    describe.each<[string, Seed, Seed, () => object]>([
      ['otro tenant', {}, { tenantId: 'tenant-b' }, () => actor()],
      ['plataforma desde un tenant', {}, { tenantId: null }, () => actor()],
      ['un tenant desde plataforma', { tenantId: null }, {}, () => platform()],
      [
        'otra empresa',
        { companyId: 'e-1' },
        { companyId: 'e-2' },
        () => restricted('e-1'),
      ],
      [
        'sin empresa',
        { companyId: 'e-1' },
        { companyId: null },
        () => restricted('e-1'),
      ],
    ])(
      'un evento ajeno detrás de propios, si el adaptador no filtra: %s',
      (_label, own, foreign, who) => {
        beforeEach(async () => {
          context = who();
          store.leak = await store.seed(own, own);
          // Los propios, solos, sí se entregan.
          expect((await api.list()).ids).toEqual(['ev-1', 'ev-2']);
          expect((await api.export()).rows).toHaveLength(2);
          record.mockClear();
          store.leak = [...store.leak, ...(await store.seed(foreign))];
        });

        it('404 en la lista, también si es el que solo anuncia otra página', async () => {
          for (const limit of ['20', '2']) {
            const res = await api.list({ limit });
            expect(res).toMatchObject(NOT_FOUND);
            expect(res.ids).toBeUndefined();
          }
        });

        it('404 en la exportación, sin archivo ni evento', async () => {
          const res = await api.export();
          expect(res).toMatchObject({ ...NOT_FOUND, disposition: null });
          expect(res.type).toContain('application/json');
          expect(record).not.toHaveBeenCalled();
        });
      },
    );

    it('ignora la identidad declarada en cabeceras', async () => {
      await store.seed({ tenantId: 'tenant-b' });
      const headers = {
        authorization: 'Bearer valor-sintetico',
        'x-tenant-id': 'tenant-b',
        'x-permissions': [...ALL, ...PLATFORM_ALL].join(),
        'x-scope': 'platform',
      };
      const [list, detail, csv] = await everyRoute(api, { headers });
      expect(list.ids).toEqual([]);
      expect(detail).toMatchObject(NOT_FOUND);
      expect(csv.rows).toEqual([]);
      context = null;
      for (const res of await everyRoute(api, { headers })) {
        expect(res).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
      }
    });

    it.each(['a%00b', 'x'.repeat(129), 'a%0Ab'])(
      '404 con el id %s, sin llegar al repositorio',
      async (eventId) => {
        expect(await api.get(eventId)).toMatchObject(NOT_FOUND);
        expect(store.scopes).toEqual([]);
      },
    );
  });

  describe.each(AUDIT_ACTIONS)('matriz de lectura: %s', (action) => {
    it.each([
      ['succeeded', undefined],
      ['denied', 'permission_missing'],
    ] as const)('%s (reason: %s)', async (outcome, reason) => {
      const event = {
        action,
        resourceType: action.split('.')[0],
        outcome,
        reason,
      } as Seed;
      const opposite = {
        ...event,
        ...(reason
          ? { outcome: 'succeeded', reason: undefined }
          : { outcome: 'denied', reason: 'permission_missing' }),
      } as Seed;
      await store.seed(
        { ...event, resourceId: 'r-1', companyId: 'e-1' },
        { ...event, resourceId: 'r-2', companyId: null },
        { ...event, resourceId: 'r-3', tenantId: 'tenant-b', companyId: 'e-1' },
        { ...event, resourceId: 'r-4', tenantId: null },
        { ...opposite, resourceId: 'r-5', companyId: 'e-1' },
      );
      const readers: [object, number[]][] = [
        [actor(), [2, 1]],
        [restricted('e-1'), [1]],
        [restricted('e-2'), []],
        [platform(), [4]],
        [actor({ tenantId: 'tenant-b' }), [3]],
      ];
      for (const [who, visible] of readers) {
        context = who;
        const { ids, body } = await api.list({ action, outcome });
        expect(ids).toEqual(visible.map((n) => `ev-${n}`));
        for (const item of body.items!) {
          expect(item).toMatchObject({ action, outcome });
          // Exacto: en un éxito no hay `reason`, ni siquiera null.
          expect((item as { reason?: string }).reason).toBe(reason);
          expect('reason' in item).toBe(outcome === 'denied');
        }
        const csv = await api.export({ action, outcome });
        expect(csv.rows).toEqual(visible.map((n) => `r-${n}`));
        for (const line of csv.text.split('\r\n').slice(1, -1)) {
          const cells = line.split(',');
          expect([cells[3], cells[9], cells[10]]).toEqual([
            action,
            outcome,
            reason ?? '',
          ]);
        }
        for (const n of [1, 2, 3, 4]) {
          expect((await api.get(`ev-${n}`)).status).toBe(
            visible.includes(n) ? 200 : 404,
          );
        }
      }
    });
  });

  describe('filtros y validación', () => {
    it.each([
      ['actorId', 'usuario-b'],
      ['resourceType', 'role-assignment'],
      ['resourceId', 'm-1/r-2'],
      ['action', 'role-assignment.delete'],
      ['outcome', 'denied'],
      ['requestId', 'req-2'],
    ])('filtra por %s', async (name, value) => {
      await store.seed(
        {},
        {
          actor: { type: 'user', id: 'usuario-b' },
          resourceType: 'role-assignment',
          resourceId: 'm-1/r-2',
          action: 'role-assignment.delete',
          requestId: 'req-2',
          outcome: 'denied',
          reason: 'role_in_use',
        },
      );
      expect((await api.list({ [name]: value })).ids).toEqual(['ev-2']);
      expect((await api.export({ [name]: value })).rows).toEqual(['m-1/r-2']);
    });

    it('incluye `from` y excluye `to`', async () => {
      await store.seed({ at: 9 }, { at: 10 }, { at: 19 }, { at: 20 });
      const range = { from: iso(10), to: iso(20) };
      expect((await api.list(range)).ids).toEqual(['ev-3', 'ev-2']);
    });

    it('400 con el detalle de cada parámetro, sin llegar al repositorio', async () => {
      const invalid = { action: 'x', from: iso(5), to: iso(5) };
      const details = [
        { field: 'action', issue: 'invalid' },
        { field: 'from', issue: 'invalid' },
      ];
      const expected = { status: 400, code: 'VALIDATION_FAILED', details };
      expect(await api.list(invalid)).toMatchObject(expected);
      const csv = await api.export(invalid);
      expect(csv).toMatchObject(expected);
      // El error no puede salir como un CSV adjunto.
      expect(csv.type).toContain('application/json');
      expect(csv.disposition).toBeNull();
      expect(store.scopes).toEqual([]);
      expect(record).not.toHaveBeenCalled();
    });
  });

  describe('paginación (§6)', () => {
    /** Ids de cada página, siguiendo el cursor. */
    const pages = async (params: Record<string, string>) => {
      const seen: (string[] | undefined)[] = [];
      let cursor: string | null | undefined;
      do {
        const { ids, body } = await api.list({
          ...params,
          ...(cursor && { cursor }),
        });
        seen.push(ids);
        cursor = body.page?.nextCursor;
        expect(body.page?.hasMore).toBe(cursor !== null);
      } while (cursor && seen.length < 10);
      return seen;
    };

    it('recorre todo sin saltar ni repetir, con fechas iguales', async () => {
      await store.seed(
        { at: 7 },
        { at: 5 },
        { tenantId: 'tenant-b', at: 5 },
        { at: 5 },
        { at: 5 },
        { at: 1 },
      );
      expect(await pages({ limit: '2' })).toEqual([
        ['ev-1', 'ev-5'],
        ['ev-4', 'ev-2'],
        ['ev-6'],
      ]);
      expect(await pages({ limit: '2', sort: 'occurredAt' })).toEqual([
        ['ev-6', 'ev-2'],
        ['ev-4', 'ev-5'],
        ['ev-1'],
      ]);
      // Una última página llena no anuncia otra.
      expect(await pages({ limit: '5' })).toHaveLength(1);
    });

    it('un cursor de otro ámbito no muestra nada de ese ámbito', async () => {
      await store.seed(
        { resourceId: 'a-1', companyId: 'e-1' },
        { resourceId: 'a-2', companyId: 'e-2' },
        { resourceId: 'b-1', tenantId: 'tenant-b' },
        { resourceId: 'b-2', tenantId: 'tenant-b' },
        { resourceId: 'p-1', tenantId: null },
        { resourceId: 'p-2', tenantId: null },
      );
      const cursorFor = async (who: object) => {
        context = who;
        const { body } = await api.list({ limit: '1' });
        return body.page!.nextCursor!;
      };
      const foreign = [
        await cursorFor(actor({ tenantId: 'tenant-b' })),
        await cursorFor(platform()),
      ];
      for (const cursor of foreign) {
        context = actor();
        expect((await api.list({ cursor })).ids).toEqual(['ev-2', 'ev-1']);
        context = restricted('e-1');
        expect((await api.list({ cursor })).ids).toEqual(['ev-1']);
      }
      const own = await cursorFor(actor());
      context = platform();
      expect((await api.list({ cursor: own })).ids).toEqual([]);
    });

    it('pide uno de más y nunca más', async () => {
      await api.list({ limit: '100' });
      expect(store.queries).toMatchObject([{ limit: 101, descending: true }]);
    });
  });

  describe('exportación (regla 7)', () => {
    it('CSV adjunto en UTF-8 con BOM y la fecha en el nombre', async () => {
      await store.seed({ resourceId: '=ñ' });
      const res = await api.export();
      expect(res.status).toBe(200);
      expect(res.type).toBe('text/csv; charset=utf-8');
      expect(res.disposition).toMatch(
        /^attachment; filename="audit-events-\d{4}-\d{2}-\d{2}\.csv"$/,
      );
      expect(res.text).toBe(
        '\ufeffoccurredAt,actorType,actorId,action,resourceType,resourceId,tenantId,companyId,requestId,outcome,reason,changes\r\n' +
          `${iso(1)},user,usuario-a,role.update,role,'=ñ,tenant-a,,req-1,succeeded,,\r\n`,
      );
    });

    it('respeta `sort` e ignora `limit` y `cursor`', async () => {
      await store.seed({ resourceId: 'r-1' }, { resourceId: 'r-2' });
      const ignored = { limit: '1', cursor: 'x' };
      expect((await api.export(ignored)).rows).toEqual(['r-2', 'r-1']);
      expect((await api.export({ sort: 'occurredAt' })).rows).toEqual([
        'r-1',
        'r-2',
      ]);
    });

    it('queda auditada con los nombres de los filtros, sin valores ni filas', async () => {
      await store.seed({});
      const params = {
        to: iso(1_000),
        actorId: 'usuario-privado',
        sort: 'occurredAt',
        limit: '5',
        otro: 'x',
      };
      const headers = { 'x-request-id': 'req-export' };
      expect((await api.export(params, { headers })).status).toBe(200);
      expect(record.mock.calls).toStrictEqual([
        [
          {
            actor: { type: 'user', id: 'usuario-a' },
            action: 'audit-export.create',
            resourceType: 'audit-export',
            resourceId: null,
            tenantId: 'tenant-a',
            changes: [
              { field: 'actorId', change: 'set' },
              { field: 'to', change: 'set' },
            ],
            requestId: 'req-export',
            outcome: 'succeeded',
          },
        ],
      ]);
    });

    it.each<[string, Record<string, string>, string | undefined]>([
      ['válido', { 'x-request-id': 'req-export' }, 'req-export'],
      ['ausente', {}, undefined],
      ['inválido', { 'x-request-id': 'con espacio' }, undefined],
      ['demasiado largo', { 'x-request-id': 'x'.repeat(129) }, undefined],
    ])(
      'X-Request-Id %s: el de la respuesta es el del evento',
      async (_label, headers, expected) => {
        const { requestId } = await api.export({}, { headers });
        expect(requestId).toMatch(/^[\w.-]{1,128}$/);
        if (expected) expect(requestId).toBe(expected);
        else expect(Object.values(headers)).not.toContain(requestId);
        expect(record.mock.calls).toMatchObject([[{ requestId }]]);
      },
    );

    it('en plataforma, el evento es de plataforma', async () => {
      context = platform();
      await api.export();
      expect(record.mock.calls).toMatchObject([
        [
          {
            actor: { type: 'platform', id: 'admin-p' },
            tenantId: null,
            changes: [],
          },
        ],
      ]);
    });

    it('un fallo al auditar no impide la exportación (regla 4)', async () => {
      record.mockRejectedValue(new Error('sin sink'));
      expect((await api.export()).status).toBe(200);
    });

    it('leer no se audita', async () => {
      await store.seed({});
      await api.list();
      await api.get('ev-1');
      expect(record).not.toHaveBeenCalled();
    });

    it('admite 10 000 filas; con una más, 422 sin auditar', async () => {
      const [event] = await store.seed({});
      store.leak = Array.from({ length: 10_000 }, () => event);
      expect((await api.export()).rows).toHaveLength(10_000);
      expect(store.queries).toMatchObject([{ limit: 10_001 }]);
      expect(record).toHaveBeenCalledTimes(1);

      store.leak = [...store.leak, event];
      const res = await api.export();
      expect(res).toMatchObject({
        status: 422,
        code: 'AUDIT_EXPORT_TOO_LARGE',
        details: [{ field: 'query', issue: 'too_long', limit: 10_000 }],
        disposition: null,
      });
      expect(res.type).toContain('application/json');
      expect(record).toHaveBeenCalledTimes(1);
    });
  });

  describe('exportación: límite y ámbito', () => {
    it('los eventos de otros ámbitos no cuentan para las 10 000 filas', async () => {
      await store.seed(
        ...Array<Seed>(10_000).fill({ companyId: 'e-1', at: 1 }),
        { companyId: null },
        { tenantId: 'tenant-b', companyId: 'e-1' },
        { tenantId: null },
      );
      context = restricted('e-1');
      const res = await api.export();
      expect(res.status).toBe(200);
      expect(res.text.startsWith('\ufeffoccurredAt,')).toBe(true);
      expect(res.rows).toHaveLength(10_000);

      // Con todo su tenant ve una más.
      context = actor();
      expect(await api.export()).toMatchObject({
        status: 422,
        code: 'AUDIT_EXPORT_TOO_LARGE',
      });
      expect(record).toHaveBeenCalledTimes(1);
    });

    it('un evento ajeno en la fila 10 001 da 404, no el 422', async () => {
      const [own, foreign] = await store.seed({}, { tenantId: 'tenant-b' });
      store.leak = [...Array<AuditEvent>(10_000).fill(own), foreign];
      expect(await api.export()).toMatchObject(NOT_FOUND);
      expect(record).not.toHaveBeenCalled();
    });
  });

  describe('permisos (§13.4)', () => {
    it.each<[string, () => object, number[]]>([
      [
        'audit:read no exporta',
        () => actor({ permissions: ['audit:read'] }),
        [200, 200, 403],
      ],
      [
        'audit:export no lee',
        () => actor({ permissions: ['audit:export'] }),
        [403, 403, 200],
      ],
      [
        'platform-audit:read no exporta',
        () => platform(['platform-audit:read']),
        [200, 404, 403],
      ],
      [
        'platform-audit:export no lee',
        () => platform(['platform-audit:export']),
        [403, 403, 200],
      ],
    ])('%s', async (_label, who, expected) => {
      await store.seed({});
      context = who();
      expect((await everyRoute(api)).map(({ status }) => status)).toEqual(
        expected,
      );
    });

    it.each<[string, () => object]>([
      ['sin permisos', () => actor({ permissions: [] })],
      ['en un contexto self', () => actor({ scope: 'self' })],
      [
        'en un tenant con los de plataforma',
        () => actor({ permissions: PLATFORM_ALL }),
      ],
      ['en plataforma con los de tenant', () => platform(ALL)],
      ['restringido sin empresas', () => restricted()],
    ])('403 %s', async (_label, who) => {
      context = who();
      for (const res of await everyRoute(api)) {
        expect(res).toMatchObject(FORBIDDEN);
      }
      expect(store.scopes).toEqual([]);
      expect(record).not.toHaveBeenCalled();
    });

    it('los cuatro permisos están en el catálogo, con su ámbito y descripción', () => {
      const catalog = api.app.get(PermissionCatalog, { strict: false });
      const describe = (key: string) => {
        const { scope, description } = catalog.get(key)!;
        return [scope, description];
      };
      expect([...ALL, ...PLATFORM_ALL].map(describe)).toEqual([
        ['tenant', 'Ver bitácora de auditoría'],
        ['tenant', 'Exportar bitácora de auditoría'],
        ['platform', 'Ver auditoría de plataforma'],
        ['platform', 'Exportar auditoría de plataforma'],
      ]);
    });
  });

  describe('runtime sin persistencia', () => {
    it.each([
      ['tenant', () => actor()],
      ['plataforma', () => platform()],
    ])('503 en las tres rutas, sin auditar: %s', async (_label, who) => {
      context = who();
      for (const res of await everyRoute(runtime)) {
        expect(res).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
        expect(res.disposition).toBeNull();
      }
      expect(record).not.toHaveBeenCalled();
    });

    it('registra los puertos de runtime: sin lectura y con el sink de log', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          RbacModule.forRoot({ permissions: [AUDIT_PERMISSIONS] }),
          AuditModule,
        ],
      }).compile();
      const audit = moduleRef.select(AuditModule);
      expect(audit.get(AuditSink)).toBeInstanceOf(LogAuditSink);
      await expect(
        audit.get(AuditRepository).append({} as NewAuditEvent),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      await moduleRef.close();
    });
  });

  it('el documento OpenAPI declara las rutas, los filtros y las formas', () => {
    const { paths } = buildOpenApiDocument(api.app);
    const operation = (path: string) => paths[path]?.get as OperationObject;
    const list = operation('/audit-events');
    const detail = operation('/audit-events/{eventId}');
    const csv = operation('/audit-events/export');
    const queryOf = ({ parameters }: OperationObject) =>
      parameters?.flatMap((p) => ('name' in p ? p.name : [])).sort();
    const filters = [
      'action',
      'actorId',
      'from',
      'outcome',
      'requestId',
      'resourceId',
      'resourceType',
      'sort',
      'to',
    ];
    expect(queryOf(csv)).toEqual(filters);
    expect(queryOf(list)).toEqual([...filters, 'cursor', 'limit'].sort());
    const contentOf = ({ responses }: OperationObject) =>
      (
        responses['200'] as {
          content: Record<string, { schema: { required: string[] } }>;
        }
      ).content;
    expect(Object.keys(contentOf(csv))).toEqual(['text/csv']);
    const event = contentOf(detail)['application/json'].schema;
    expect(event.required).toHaveLength(11);
    expect(event.required).not.toContain('reason');
    expect(contentOf(list)['application/json'].schema).toMatchObject({
      properties: { items: { items: event } },
    });
  });
});
