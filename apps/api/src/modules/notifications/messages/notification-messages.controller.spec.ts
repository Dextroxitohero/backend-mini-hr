import { randomBytes, randomUUID } from 'node:crypto';
import type { LoggerService } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OperationObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { AuditSink, LogAuditSink } from '@app/audit';
import { AUTHORIZATION_CONTEXT_PROVIDER } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import {
  EmailJobQueue,
  MessageRepository,
  NotificationPreferenceRepository,
} from '@app/notifications';
import type {
  EmailJobPayload,
  EmailJobRequest,
  MessageListQuery,
  MessageTransition,
  NotificationMessageRecord,
} from '@app/notifications';
import { configureHttpApp } from '../../../http-app';
import { buildOpenApiDocument } from '../../../openapi';
import { RbacModule } from '../../rbac';
import { NotificationsModule } from '../notifications.module';
import { NOTIFICATIONS_PERMISSIONS } from '../notifications.permissions';
import { RetryMessageUseCase } from './retry-message.use-case';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};
const TO = 'persona.privada@empresa.example';
const OTP = randomBytes(8).toString('hex');
const CREATED_AT = Date.UTC(2026, 11, 31, 18, 30);
/** Ordenados: `id(1) < id(2)`. */
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const message = (
  n: number,
  overrides: Partial<NotificationMessageRecord> = {},
): NotificationMessageRecord => ({
  id: id(n),
  tenantId: 'tenant-a',
  companyId: null,
  userId: 'usuario-b',
  channel: 'email',
  eventType: 'welcome',
  templateCode: 'welcome',
  templateVersion: 1,
  recipient: 'p***@e***.example',
  idempotencyKey: randomUUID(),
  retryOf: null,
  status: 'queued',
  retryable: false,
  failureReason: null,
  attempts: 0,
  provider: null,
  providerMessageId: null,
  createdAt: new Date(CREATED_AT + n),
  sentAt: null,
  deliveredAt: null,
  ...overrides,
});
const failedMessage = (
  n: number,
  overrides: Partial<NotificationMessageRecord> = {},
) =>
  message(n, {
    status: 'failed',
    retryable: true,
    failureReason: 'network',
    attempts: 5,
    ...overrides,
  });

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Registro en memoria: solo existe en este spec. */
class InMemoryMessages implements MessageRepository {
  rows: NotificationMessageRecord[] = [];
  readonly tenants: string[] = [];
  readonly queries: MessageListQuery[] = [];
  /** Un adaptador defectuoso, que no filtra por tenant ni por empresa. */
  leaky = false;

  reset(): void {
    this.rows = [];
    this.tenants.length = 0;
    this.queries.length = 0;
    this.leaky = false;
  }

  private in(tenantId: string) {
    this.tenants.push(tenantId);
    return this.rows.filter((r) => this.leaky || r.tenantId === tenantId);
  }

  create = () => Promise.reject(new Error('sin uso'));

  findById(tenantId: string, messageId: string) {
    return Promise.resolve(
      this.in(tenantId).find((r) => r.id === messageId) ?? null,
    );
  }

  list(tenantId: string, query: MessageListQuery) {
    this.queries.push(query);
    const { status, channel, eventType, companyIds, after } = query;
    const position = (r: { createdAt: Date; id: string }) =>
      `${r.createdAt.toISOString()} ${r.id}`;
    const order = (a: string, b: string) =>
      query.descending ? compare(b, a) : compare(a, b);
    return Promise.resolve(
      this.in(tenantId)
        .filter(
          (r) =>
            (!status || r.status === status) &&
            (!channel || r.channel === channel) &&
            (!eventType || r.eventType === eventType) &&
            (this.leaky || !companyIds || companyIds.includes(r.companyId!)) &&
            (!after || order(position(r), position(after)) > 0),
        )
        .sort((a, b) => order(position(a), position(b)))
        .slice(0, query.limit),
    );
  }

  transition(
    tenantId: string,
    key: string,
    { from, failureReason, changes }: MessageTransition,
  ) {
    const index = this.rows.findIndex(
      (r) =>
        r.tenantId === tenantId &&
        r.idempotencyKey === key &&
        from.includes(r.status) &&
        (failureReason === undefined || r.failureReason === failureReason),
    );
    if (index < 0) return Promise.resolve(null);
    this.rows[index] = { ...this.rows[index], ...changes };
    return Promise.resolve(this.rows[index]);
  }
}

const store = new InMemoryMessages();
const jobs = new Map<string, EmailJobPayload>();
const enqueue = jest.fn<Promise<void>, [EmailJobRequest]>();
/** Claves encoladas por un reintento: pendientes, aún no han fallado. */
const pending = new Set<string>();
const findPreferences = jest.fn<Promise<object[]>, []>();
const queue: EmailJobQueue = {
  enqueue,
  find: (tenantId, key) => {
    if (pending.has(key)) {
      return Promise.resolve({ failed: false, payload: null });
    }
    const payload = jobs.get(`${tenantId}/${key}`);
    return Promise.resolve(payload ? { failed: true, payload } : null);
  },
  discard: (tenantId, key) => {
    jobs.delete(`${tenantId}/${key}`);
    return Promise.resolve();
  },
};
/** Guarda el job fallido del que sale el reintento. */
const keepJob = (
  { tenantId, idempotencyKey }: NotificationMessageRecord,
  overrides: Partial<EmailJobPayload> = {},
) =>
  jobs.set(`${tenantId}/${idempotencyKey}`, {
    idempotencyKey,
    to: TO,
    template: 'welcome',
    templateVersion: 1,
    variables: {
      firstName: 'Ana',
      companyName: 'Empresa',
      loginUrl: 'https://app.example.invalid/login',
    },
    expiresAt: '2026-12-31T18:45:00.000Z',
    ...overrides,
  });

const record = jest.fn<Promise<void>, unknown[]>();

/** `null`: sin sesión. */
let context: unknown;
const actor = (overrides: object = {}) => ({
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions: ['notifications:read', 'notifications:retry'],
  ...overrides,
});
const restricted = (...companyIds: string[]) =>
  actor({ companyAccess: { kind: 'restricted', companyIds } });

/** Con `persistence: false`, los puertos son los de runtime. */
async function start({ persistence }: { persistence: boolean }) {
  const builder = Test.createTestingModule({
    imports: [
      RbacModule.forRoot({ permissions: [NOTIFICATIONS_PERMISSIONS] }),
      NotificationsModule,
    ],
  })
    .overrideProvider(AUTHORIZATION_CONTEXT_PROVIDER)
    .useValue({ getContext: () => Promise.resolve(context) });
  if (persistence) {
    builder
      .overrideProvider(MessageRepository)
      .useValue(store)
      .overrideProvider(EmailJobQueue)
      .useValue(queue)
      .overrideProvider(NotificationPreferenceRepository)
      .useValue({ findByUser: findPreferences })
      .overrideProvider(AuditSink)
      .useValue({ record });
  }
  const app = (
    await builder.compile()
  ).createNestApplication<NestExpressApplication>({ logger: false });
  configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api/v1/notifications/messages`;

  const send = async (method: string, path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base}${path}`, { method, ...init });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    const body = JSON.parse(text) as Record<string, unknown> & {
      error?: { code: string; details?: object[] };
      items?: { id: string }[];
      page?: { nextCursor: string | null };
    };
    return { status: res.status, code: body.error?.code, body, text };
  };
  return {
    app,
    list: (query = '', init?: RequestInit) => send('GET', query, init),
    get: (messageId: string, init?: RequestInit) =>
      send('GET', `/${messageId}`, init),
    retry: (messageId: string, init?: RequestInit) =>
      send('POST', `/${messageId}/retry`, init),
  };
}
type Api = Awaited<ReturnType<typeof start>>;

const NOT_FOUND = { status: 404, code: 'NOT_FOUND' };
const FORBIDDEN = { status: 403, code: 'FORBIDDEN' };
const CONFLICT = { status: 409, code: 'CONFLICT' };

describe('/notifications/messages (contracts/API.md §12)', () => {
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
    jobs.clear();
    pending.clear();
    enqueue.mockReset().mockImplementation(({ idempotencyKey }) => {
      pending.add(idempotencyKey);
      return Promise.resolve();
    });
    record.mockReset().mockResolvedValue(undefined);
    findPreferences.mockReset().mockResolvedValue([]);
    context = actor();
  });

  /** Las tres rutas, sobre el mismo mensaje. */
  const everyRoute = (target: Api, messageId: string, init?: RequestInit) =>
    Promise.all([
      target.list('', init),
      target.get(messageId, init),
      target.retry(messageId, init),
    ]);

  describe('respuesta', () => {
    it('detalle: exactamente los campos del contrato', async () => {
      store.rows = [
        failedMessage(1, {
          provider: 'resend',
          providerMessageId: 'email-1',
          sentAt: new Date(CREATED_AT),
          deliveredAt: new Date(CREATED_AT + 1_000),
        }),
      ];
      const res = await api.get(id(1));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: id(1),
        channel: 'email',
        eventType: 'welcome',
        templateCode: 'welcome',
        templateVersion: 1,
        recipient: 'p***@e***.example',
        status: 'failed',
        retryable: true,
        attempts: 5,
        createdAt: '2026-12-31T18:30:00.001Z',
        sentAt: '2026-12-31T18:30:00.000Z',
        deliveredAt: '2026-12-31T18:30:01.000Z',
      });
      expect((await api.list()).body.items).toEqual([res.body]);
    });

    it('ni secretos, ni destino completo, ni datos internos, aunque el adaptador los guarde', async () => {
      const row = failedMessage(1, { recipient: TO });
      Object.assign(row, { body: OTP, variables: { otp: OTP } });
      store.rows = [row];
      keepJob(row);
      for (const res of [
        await api.list(),
        await api.get(id(1)),
        await api.retry(id(1)),
      ]) {
        expect(res.status).toBeLessThan(300);
        expect(res.text).toContain('p***@e***.example');
        for (const text of [
          TO,
          OTP,
          'tenant-a',
          'usuario-b',
          'network',
          row.idempotencyKey,
        ]) {
          expect(res.text).not.toContain(text);
        }
      }
    });

    it('un destino que no se puede enmascarar es null', async () => {
      store.rows = [
        message(1, { recipient: null }),
        message(2, { recipient: 'persona@localhost' }),
      ];
      expect((await api.get(id(1))).body.recipient).toBeNull();
      expect((await api.get(id(2))).body.recipient).toBeNull();
    });

    it('retryable solo es true con failed', async () => {
      store.rows = [message(1, { status: 'sent', retryable: true })];
      expect((await api.get(id(1))).body.retryable).toBe(false);
    });
  });

  describe('lista', () => {
    const ids = (res: { body: { items?: { id: string }[] } }) =>
      res.body.items?.map((item) => item.id);

    it('del más reciente al más antiguo por defecto; sort=createdAt, al revés', async () => {
      store.rows = [message(1), message(3), message(2)];
      expect(ids(await api.list())).toEqual([id(3), id(2), id(1)]);
      expect(ids(await api.list('?sort=createdAt'))).toEqual([
        id(1),
        id(2),
        id(3),
      ]);
    });

    it.each(['createdAt', '-createdAt'])(
      'pagina con sort=%s sin saltar ni repetir, también con la misma fecha',
      async (sort) => {
        const createdAt = new Date(CREATED_AT);
        store.rows = [1, 2, 3, 4, 5].map((n) =>
          message(n, n < 4 ? { createdAt } : {}),
        );
        const seen: string[] = [];
        let cursor = '';
        for (const size of [2, 2, 1]) {
          const res = await api.list(`?limit=2&sort=${sort}${cursor}`);
          const { nextCursor } = res.body.page!;
          expect(ids(res)).toHaveLength(size);
          expect(res.body.page).toEqual({
            limit: 2,
            nextCursor,
            hasMore: size === 2 && seen.length < 4 && nextCursor !== null,
          });
          seen.push(...ids(res)!);
          cursor = `&cursor=${nextCursor}`;
        }
        const ascending = [1, 2, 3, 4, 5].map(id);
        expect(seen).toEqual(
          sort === 'createdAt' ? ascending : ascending.reverse(),
        );
        expect(cursor).toBe('&cursor=null');
      },
    );

    it('usa limit 20 por defecto y admite 100', async () => {
      expect((await api.list()).body.page).toEqual({
        limit: 20,
        nextCursor: null,
        hasMore: false,
      });
      expect((await api.list('?limit=100')).status).toBe(200);
      expect(store.queries.map(({ limit }) => limit)).toEqual([21, 101]);
    });

    it('filtra por estado, canal y tipo; ignora parámetros desconocidos', async () => {
      store.rows = [
        failedMessage(1),
        message(2),
        message(3, { eventType: 'invitation' }),
      ];
      expect(ids(await api.list('?status=failed'))).toEqual([id(1)]);
      expect(ids(await api.list('?eventType=invitation'))).toEqual([id(3)]);
      expect(ids(await api.list('?status=queued&eventType=welcome'))).toEqual([
        id(2),
      ]);
      expect(ids(await api.list('?channel=email&tenantId=tenant-b'))).toEqual([
        id(3),
        id(2),
        id(1),
      ]);
      expect(store.queries.at(-1)).toMatchObject({ channel: 'email' });
      expect(new Set(store.tenants)).toEqual(new Set(['tenant-a']));
    });

    const cursor = (...value: unknown[]) =>
      `cursor=${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
    const AT = '2026-12-31T18:30:00.000Z';
    it.each<[string, string, string]>([
      ['limit=0', 'limit', 'out_of_range'],
      ['limit=101', 'limit', 'out_of_range'],
      ['limit=1.5', 'limit', 'out_of_range'],
      ['limit=', 'limit', 'out_of_range'],
      ['limit=1&limit=2', 'limit', 'out_of_range'],
      ['sort=recipient', 'sort', 'invalid'],
      ['status=enviado', 'status', 'invalid'],
      ['status=failed&status=sent', 'status', 'invalid'],
      ['status=', 'status', 'invalid'],
      ['channel=sms', 'channel', 'invalid'],
      ['eventType=constructor', 'eventType', 'invalid'],
      ['cursor=x', 'cursor', 'invalid'],
      ['cursor=', 'cursor', 'invalid'],
      [cursor('-createdAt', AT), 'cursor', 'invalid'],
      // De otro orden.
      [cursor('createdAt', AT, id(1)), 'cursor', 'invalid'],
      [cursor('-createdAt', 'ayer', id(1)), 'cursor', 'invalid'],
      [cursor('-createdAt', AT, 'x'), 'cursor', 'invalid'],
    ])('400 con %s', async (query, field, issue) => {
      const res = await api.list(`?${query}`);
      expect(res).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
      expect(res.body.error?.details).toEqual([{ field, issue }]);
      expect(store.queries).toEqual([]);
    });
  });

  describe('reintento', () => {
    it('202 queued, con una clave nueva del servidor aunque el cliente envíe otra', async () => {
      const row = failedMessage(1);
      store.rows = [row];
      keepJob(row);
      const forged = randomUUID();
      const res = await api.retry(id(1), {
        headers: {
          'content-type': 'application/json',
          'idempotency-key': forged,
        },
        body: JSON.stringify({ idempotencyKey: forged, to: 'x@malo.com' }),
      });
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({
        id: id(1),
        status: 'queued',
        retryable: false,
        attempts: 0,
      });
      const [[job]] = enqueue.mock.calls;
      expect(job.to).toBe(TO);
      expect([row.idempotencyKey, forged]).not.toContain(job.idempotencyKey);
      expect(store.rows[0].idempotencyKey).toBe(job.idempotencyKey);

      expect(await api.retry(id(1))).toMatchObject(CONFLICT);
      expect(enqueue).toHaveBeenCalledTimes(1);
    });

    it.each<[string, Partial<NotificationMessageRecord>]>([
      ['queued', { status: 'queued', retryable: false }],
      ['sent', { status: 'sent', retryable: false }],
      ['delivered', { status: 'delivered', retryable: false }],
      ['failed no reintentable', { retryable: false }],
      ['rebotado', { retryable: false, failureReason: 'bounced' }],
    ])('409 si está %s', async (_name, state) => {
      const row = failedMessage(1, state);
      store.rows = [row];
      keepJob(row);
      expect(await api.retry(id(1))).toMatchObject(CONFLICT);
      expect(store.rows).toEqual([row]);
      expect(enqueue).not.toHaveBeenCalled();
    });

    it('409 si sus secretos o su job ya no existen', async () => {
      store.rows = [failedMessage(1), failedMessage(2)];
      keepJob(store.rows[0], { secretsRemoved: true });
      expect(await api.retry(id(1))).toMatchObject(CONFLICT);
      expect(await api.retry(id(2))).toMatchObject(CONFLICT);
      expect(enqueue).not.toHaveBeenCalled();
    });

    it('409 si el usuario desactivó ese tipo no crítico', async () => {
      const row = failedMessage(1);
      store.rows = [row];
      keepJob(row);
      findPreferences.mockResolvedValue([
        {
          tenantId: row.tenantId,
          userId: row.userId,
          eventType: 'welcome',
          channel: 'email',
          allowed: false,
        },
      ]);
      expect(await api.retry(id(1))).toMatchObject(CONFLICT);
      expect(store.rows).toEqual([row]);
      expect(enqueue).not.toHaveBeenCalled();
    });

    it('409 si hay otro reintento en curso', async () => {
      const row = failedMessage(1);
      store.rows = [row];
      keepJob(row);
      // Ninguno sigue hasta que los dos han leído el mensaje como failed.
      let release: () => void = () => undefined;
      const both = new Promise<void>((resolve) => (release = resolve));
      findPreferences.mockImplementation(async () => {
        if (findPreferences.mock.calls.length === 2) release();
        await both;
        return [];
      });
      const results = await Promise.all([api.retry(id(1)), api.retry(id(1))]);
      expect(results.map(({ status }) => status).sort()).toEqual([202, 409]);
      expect(enqueue).toHaveBeenCalledTimes(1);
    });

    it('503 si falla la cola, y sigue siendo reintentable', async () => {
      const row = failedMessage(1);
      store.rows = [row];
      keepJob(row);
      enqueue.mockRejectedValueOnce(new Error('caída'));
      expect(await api.retry(id(1))).toMatchObject({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
      });
      expect((await api.retry(id(1))).status).toBe(202);
    });
  });

  describe('alcance', () => {
    it('otro tenant: 404 en detalle y reintento, y fuera de la lista', async () => {
      const row = failedMessage(1, { tenantId: 'tenant-b' });
      store.rows = [row];
      keepJob(row);
      const [list, detail, retry] = await everyRoute(api, id(1));
      expect(list.body.items).toEqual([]);
      expect(detail).toMatchObject(NOT_FOUND);
      expect(retry).toMatchObject(NOT_FOUND);
      expect(store.rows).toEqual([row]);
      // Igual que uno que no existe.
      const { error: missing } = (await api.get(id(9))).body;
      expect(detail.body.error).toEqual({
        ...missing,
        requestId: expect.any(String) as string,
      });
    });

    it.each<[string, Partial<NotificationMessageRecord>, () => object]>([
      ['otro tenant', { tenantId: 'tenant-b' }, () => actor()],
      [
        'otra empresa',
        { companyId: 'empresa-2' },
        () => restricted('empresa-1'),
      ],
    ])(
      '404 en las tres rutas si el adaptador no filtra: %s',
      async (_name, overrides, who) => {
        store.leaky = true;
        const row = failedMessage(1, overrides);
        store.rows = [row, message(2, { companyId: 'empresa-1' })];
        keepJob(row);
        context = who();
        for (const res of await everyRoute(api, id(1))) {
          expect(res).toMatchObject(NOT_FOUND);
        }
        expect(enqueue).not.toHaveBeenCalled();
      },
    );

    it('restringido a empresas: solo las suyas, y nada de todo el tenant', async () => {
      store.rows = [
        failedMessage(1, { companyId: 'empresa-1' }),
        failedMessage(2, { companyId: 'empresa-2' }),
        failedMessage(3),
      ];
      store.rows.forEach((row) => keepJob(row));
      context = restricted('empresa-1');
      const [list, detail, retry] = await everyRoute(api, id(1));
      expect(list.body.items).toHaveLength(1);
      expect([list.status, detail.status, retry.status]).toEqual([
        200, 200, 202,
      ]);
      for (const n of [2, 3]) {
        expect(await api.get(id(n))).toMatchObject(NOT_FOUND);
        expect(await api.retry(id(n))).toMatchObject(NOT_FOUND);
      }
    });

    it('sin restricción de empresa, alcanza todas', async () => {
      store.rows = [message(1, { companyId: 'empresa-1' }), message(2)];
      expect((await api.list()).body.items).toHaveLength(2);
      expect(store.queries[0]).not.toHaveProperty('companyIds');
    });

    it.each(['x', '1', 'a%00b', `${id(1)}x`])(
      '404 con el id %s, sin llegar al repositorio',
      async (messageId) => {
        expect(await api.get(messageId)).toMatchObject(NOT_FOUND);
        expect(await api.retry(messageId)).toMatchObject(NOT_FOUND);
        expect(store.tenants).toEqual([]);
      },
    );

    it('un id en mayúsculas es el mismo mensaje (L-4)', async () => {
      const messageId = 'abcdef00-9dc0-41d1-9245-5ffdce74fad2';
      const row = failedMessage(1, { id: messageId });
      store.rows = [row];
      keepJob(row);
      const upper = messageId.toUpperCase();
      expect((await api.get(upper)).body.id).toBe(messageId);
      expect((await api.retry(upper)).status).toBe(202);
    });

    it('ignora la identidad declarada en cabeceras', async () => {
      const row = failedMessage(1, { tenantId: 'tenant-b' });
      store.rows = [row];
      keepJob(row);
      const headers = {
        authorization: 'Bearer valor-sintetico',
        cookie: 'session=valor-sintetico',
        'x-user-id': 'usuario-b',
        'x-tenant-id': 'tenant-b',
        'x-permissions': 'notifications:read,notifications:retry',
        'x-scope': 'platform',
      };
      const [list, ...others] = await everyRoute(api, id(1), { headers });
      expect(list.body.items).toEqual([]);
      for (const res of others) expect(res).toMatchObject(NOT_FOUND);
      expect(new Set(store.tenants)).toEqual(new Set(['tenant-a']));

      context = null;
      for (const res of await everyRoute(api, id(1), { headers })) {
        expect(res).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
      }
    });
  });

  describe('permisos', () => {
    it('cada ruta exige el suyo', async () => {
      const row = failedMessage(1);
      store.rows = [row];
      keepJob(row);
      context = actor({ permissions: ['notifications:read'] });
      expect(
        (await everyRoute(api, id(1))).map(({ status }) => status),
      ).toEqual([200, 200, 403]);
      context = actor({ permissions: ['notifications:retry'] });
      expect(
        (await everyRoute(api, id(1))).map(({ status }) => status),
      ).toEqual([403, 403, 202]);
    });

    it.each([
      ['sin permisos', () => actor({ permissions: [] })],
      ['en un contexto self', () => actor({ scope: 'self' })],
      ['en plataforma', () => actor({ scope: 'platform', tenantId: null })],
      ['restringido sin empresas', () => restricted()],
    ])('403 %s', async (_name, who) => {
      store.rows = [failedMessage(1)];
      context = who();
      for (const res of await everyRoute(api, id(1))) {
        expect(res).toMatchObject(FORBIDDEN);
      }
      expect(store.tenants).toEqual([]);
    });

    it('los dos permisos son de tenant', () => {
      expect(NOTIFICATIONS_PERMISSIONS).toEqual([
        {
          key: 'notifications:read',
          scope: 'tenant',
          description: 'Ver historial y estado de notificaciones',
        },
        {
          key: 'notifications:retry',
          scope: 'tenant',
          description: 'Reintentar notificaciones fallidas',
        },
      ]);
    });
  });

  describe('auditoría del reintento (BE-12-002)', () => {
    const REQUEST_ID = 'req-1';
    const headers = { 'x-request-id': REQUEST_ID };
    /** Un solo evento, exacto: sin destino, motivo del fallo ni claves. */
    const audited = (event: object) => [
      [
        {
          actor: { type: 'user', id: 'usuario-a' },
          action: 'notification-message.retry',
          resourceType: 'notification-message',
          resourceId: id(1),
          tenantId: 'tenant-a',
          companyId: null,
          requestId: REQUEST_ID,
          outcome: 'denied',
          ...event,
        },
      ],
    ];
    const seed = (overrides: Partial<NotificationMessageRecord> = {}) => {
      const row = failedMessage(1, overrides);
      store.rows = [row];
      keepJob(row);
    };

    it.each([null, 'empresa-1'])(
      'reintentado, de la empresa %s: succeeded',
      async (companyId) => {
        seed({ companyId });
        expect((await api.retry(id(1), { headers })).status).toBe(202);
        expect(record.mock.calls).toEqual(
          audited({ companyId, outcome: 'succeeded' }),
        );
      },
    );

    it('no reintentable: por su estado, sin datos o desactivado por el usuario', async () => {
      const denied = audited({
        companyId: 'empresa-1',
        reason: 'not_retryable',
      });
      const attempt = async () => {
        record.mockClear();
        expect(await api.retry(id(1), { headers })).toMatchObject(CONFLICT);
        expect(record.mock.calls).toEqual(denied);
      };
      seed({ companyId: 'empresa-1', status: 'sent', retryable: false });
      await attempt();
      seed({ companyId: 'empresa-1' });
      jobs.clear();
      await attempt();
      seed({ companyId: 'empresa-1' });
      findPreferences.mockResolvedValue([
        {
          tenantId: 'tenant-a',
          userId: 'usuario-b',
          eventType: 'welcome',
          channel: 'email',
          allowed: false,
        },
      ]);
      await attempt();
    });

    it('de otra empresa: 404 y company_not_held', async () => {
      seed({ companyId: 'empresa-2' });
      context = restricted('empresa-1');
      expect(await api.retry(id(1), { headers })).toMatchObject(NOT_FOUND);
      expect(record.mock.calls).toEqual(
        audited({ companyId: 'empresa-2', reason: 'company_not_held' }),
      );
    });

    it('de otro tenant, si el adaptador no filtra: out_of_scope, sin su empresa', async () => {
      store.leaky = true;
      seed({ tenantId: 'tenant-b', companyId: 'empresa-b' });
      expect(await api.retry(id(1), { headers })).toMatchObject(NOT_FOUND);
      expect(record.mock.calls).toEqual(audited({ reason: 'out_of_scope' }));
    });

    it.each<[string, () => object, object]>([
      [
        'sin el permiso',
        () => actor({ permissions: ['notifications:read'] }),
        { reason: 'permission_missing' },
      ],
      [
        'en un contexto self',
        () => actor({ scope: 'self' }),
        { reason: 'actor_scope_not_allowed' },
      ],
      [
        'en plataforma',
        () => actor({ scope: 'platform', tenantId: null }),
        {
          actor: { type: 'platform', id: 'usuario-a' },
          tenantId: null,
          reason: 'actor_scope_not_allowed',
        },
      ],
    ])('403 %s', async (_name, who, event) => {
      seed();
      context = who();
      expect(await api.retry(id(1), { headers })).toMatchObject(FORBIDDEN);
      expect(record.mock.calls).toEqual(audited(event));
      // No se lee el mensaje: el evento no dice si existe.
      expect(store.tenants).toEqual([]);
    });

    it('403: el id de la ruta se registra como se guarda, o null si no puede ser uno', async () => {
      const upper = 'ABCDEF00-9DC0-41D1-9245-5FFDCE74FAD2';
      context = actor({ permissions: [] });
      await api.retry(upper);
      await api.retry('persona@empresa.example');
      expect(
        record.mock.calls.map(
          ([event]) => (event as { resourceId: unknown }).resourceId,
        ),
      ).toEqual([upper.toLowerCase(), null]);
    });

    it('no hay evento si no existe, sin sesión, si falla la cola, con un contexto inválido ni al leer', async () => {
      expect(await api.retry(id(9))).toMatchObject(NOT_FOUND);
      seed();
      enqueue.mockRejectedValueOnce(new Error('caída'));
      expect((await api.retry(id(1))).status).toBe(503);
      await api.get(id(1));
      await api.list();
      context = restricted();
      expect(await api.retry(id(1))).toMatchObject(FORBIDDEN);
      context = actor({ permissions: [] });
      expect(await api.get(id(1))).toMatchObject(FORBIDDEN);
      context = null;
      expect((await api.retry(id(1))).status).toBe(401);
      expect(record).not.toHaveBeenCalled();
    });

    it('un fallo de la auditoría no cambia la respuesta', async () => {
      record.mockRejectedValue(new Error('sink caído'));
      seed();
      expect((await api.retry(id(1))).status).toBe(202);
      expect(await api.retry(id(1))).toMatchObject(CONFLICT);
      context = actor({ permissions: [] });
      expect(await api.retry(id(1))).toMatchObject(FORBIDDEN);
      expect(record).toHaveBeenCalledTimes(3);
    });

    it('el caso de uso comprueba y audita el permiso aunque la ruta no lo haga', async () => {
      seed();
      const denied = actor({ permissions: [] }) as AuthorizationContext;
      await expect(
        api.app
          .get(RetryMessageUseCase, { strict: false })
          .execute(denied, id(1)),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'permission_missing' }),
      );
      expect(enqueue).not.toHaveBeenCalled();
    });

    it('en runtime solo se escribe en el log', () => {
      expect(
        runtime.app
          .select(NotificationsModule)
          .get(AuditSink, { strict: true }),
      ).toBeInstanceOf(LogAuditSink);
    });
  });

  it('runtime sin persistencia: 503 con sesión en las tres rutas', async () => {
    for (const res of await everyRoute(runtime, id(1))) {
      expect(res).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
    }
    const jobQueue = runtime.app.get(EmailJobQueue, { strict: false });
    for (const call of [
      jobQueue.find('tenant-a', id(1)),
      jobQueue.enqueue({} as EmailJobRequest),
      jobQueue.discard('tenant-a', id(1)),
    ]) {
      await expect(call).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    }
  });

  it('el documento OpenAPI declara las rutas, los filtros y la forma', () => {
    const { paths } = buildOpenApiDocument(api.app);
    const list = paths['/notifications/messages']?.get as OperationObject;
    expect(
      list.parameters?.flatMap((p) => ('name' in p ? p.name : [])).sort(),
    ).toEqual(['channel', 'cursor', 'eventType', 'limit', 'sort', 'status']);
    const schemaOf = (operation: OperationObject, status: string) =>
      (
        operation.responses[status] as {
          content: Record<string, { schema: { required: string[] } }>;
        }
      ).content['application/json'].schema;
    const detail = paths['/notifications/messages/{messageId}']
      ?.get as OperationObject;
    const retry = paths['/notifications/messages/{messageId}/retry']
      ?.post as OperationObject;
    expect(schemaOf(detail, '200').required).toHaveLength(12);
    expect(schemaOf(retry, '202')).toEqual(schemaOf(detail, '200'));
    expect(schemaOf(list, '200')).toMatchObject({
      properties: { items: { items: schemaOf(detail, '200') } },
    });
  });
});
