import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OperationObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { AuditSink } from '@app/audit';
import {
  AuthorizationIdentityProvider,
  RoleAssignmentReadRepository,
  RoleReadRepository,
} from '@app/authz';
import { NotificationPreferenceRepository } from '@app/notifications';
import type {
  NotificationPreferenceRecord,
  NotificationPreferenceSetting,
} from '@app/notifications';
import { configureHttpApp } from '../../../http-app';
import { buildOpenApiDocument } from '../../../openapi';
import { RbacModule } from '../../rbac';
import { NotificationsModule } from '../notifications.module';
import { NOTIFICATIONS_PERMISSIONS } from '../notifications.permissions';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

/** Adaptador en memoria: solo existe en este spec. */
class InMemoryPreferences implements NotificationPreferenceRepository {
  records: NotificationPreferenceRecord[] = [];
  /** Dueño de cada llamada y si escribía. */
  readonly calls: [operation: string, tenantId: string, userId: string][] = [];
  /** Un adaptador defectuoso, que no filtra por dueño. */
  leaky = false;

  reset(): void {
    this.records = [];
    this.calls.length = 0;
    this.leaky = false;
  }

  private of(tenantId: string, userId: string) {
    return this.records.filter(
      (r) => this.leaky || (r.tenantId === tenantId && r.userId === userId),
    );
  }

  findByUser(tenantId: string, userId: string) {
    this.calls.push(['find', tenantId, userId]);
    return Promise.resolve(this.of(tenantId, userId));
  }

  save(
    tenantId: string,
    userId: string,
    settings: readonly NotificationPreferenceSetting[],
  ) {
    this.calls.push(['save', tenantId, userId]);
    const before = this.of(tenantId, userId);
    this.records = [
      ...this.records.filter(
        (r) =>
          r.tenantId !== tenantId ||
          r.userId !== userId ||
          !settings.some(
            (s) => s.eventType === r.eventType && s.channel === r.channel,
          ),
      ),
      ...settings.map((s) => ({ ...s, tenantId, userId })),
    ];
    return Promise.resolve({ before, after: this.of(tenantId, userId) });
  }
}

const store = new InMemoryPreferences();
const record = jest.fn<Promise<void>, unknown[]>();
/** `null`: sin sesión. */
let identity: unknown;

const user = (overrides: object = {}) => ({
  userId: 'usuario-a',
  membershipId: 'membresia-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  ...overrides,
});

const setting = (eventType: unknown, allowed: unknown = false) => ({
  eventType,
  channel: 'email',
  allowed,
});

const saved = (
  eventType: NotificationPreferenceSetting['eventType'],
  overrides: Partial<NotificationPreferenceRecord> = {},
): NotificationPreferenceRecord => ({
  tenantId: 'tenant-a',
  userId: 'usuario-a',
  eventType,
  channel: 'email',
  allowed: false,
  ...overrides,
});

/** Respuesta completa, con los no críticos indicados desactivados. */
const allExcept = (...disabled: string[]) => ({
  items: [
    ['otp', true],
    ['password-recovery', true],
    ['invitation', false],
    ['welcome', false],
  ].map(([eventType, critical]) => ({
    eventType,
    channel: 'email',
    allowed: !disabled.includes(String(eventType)),
    critical,
  })),
});

/** Con `persistence: false`, los puertos de preferencias son los de runtime. */
async function start({ persistence }: { persistence: boolean }) {
  const builder = Test.createTestingModule({
    imports: [
      RbacModule.forRoot({ permissions: [NOTIFICATIONS_PERMISSIONS] }),
      NotificationsModule,
    ],
  })
    .overrideProvider(AuthorizationIdentityProvider)
    .useValue({ getIdentity: () => Promise.resolve(identity) })
    // Sin roles: estas rutas no exigen ningún permiso.
    .overrideProvider(RoleReadRepository)
    .useValue({ findByIds: () => Promise.resolve([]) })
    .overrideProvider(RoleAssignmentReadRepository)
    .useValue({ findByMembership: () => Promise.resolve([]) });
  if (persistence) {
    builder
      .overrideProvider(NotificationPreferenceRepository)
      .useValue(store)
      .overrideProvider(AuditSink)
      .useValue({ record });
  }
  const app = (
    await builder.compile()
  ).createNestApplication<NestExpressApplication>({ logger: false });
  configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
  await app.listen(0, '127.0.0.1');
  const url = `${await app.getUrl()}/api/v1/notification-preferences`;

  const send = async (method: string, body?: unknown, headers = {}) => {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const json = (await res.json()) as {
      error?: { code: string; details?: object[] };
    };
    return {
      status: res.status,
      code: json.error?.code,
      details: json.error?.details,
      body: json,
    };
  };
  return {
    app,
    get: (headers?: object) => send('GET', undefined, headers),
    put: (body?: unknown, headers?: object) => send('PUT', body, headers),
  };
}

type Api = Awaited<ReturnType<typeof start>>;

describe('/notification-preferences (contracts/API.md §12)', () => {
  let api: Api;
  let runtime: Api;

  beforeAll(async () => {
    api = await start({ persistence: true });
    runtime = await start({ persistence: false });
  });
  afterAll(async () => {
    await api.app.close();
    await runtime.app.close();
  });
  beforeEach(() => {
    store.reset();
    record.mockReset().mockResolvedValue(undefined);
    identity = user();
  });

  describe('preferencias', () => {
    it('GET sin registros: todas las combinaciones, permitidas', async () => {
      const res = await api.get();
      expect(res.status).toBe(200);
      expect(res.body).toEqual(allExcept());
    });

    it('PUT desactiva un no crítico y devuelve todas; GET lo respeta', async () => {
      const res = await api.put({ items: [setting('welcome')] });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(allExcept('welcome'));
      expect((await api.get()).body).toEqual(allExcept('welcome'));
    });

    it('PUT solo cambia las indicadas', async () => {
      await api.put({ items: [setting('welcome')] });
      const res = await api.put({ items: [setting('invitation')] });
      expect(res.body).toEqual(allExcept('invitation', 'welcome'));
      const back = await api.put({ items: [setting('welcome', true)] });
      expect(back.body).toEqual(allExcept('invitation'));
    });

    it('PUT acepta todas las combinaciones a la vez, como las devuelve el GET (L-2)', async () => {
      const items = [
        setting('otp', true),
        setting('password-recovery', true),
        setting('invitation'),
        setting('welcome'),
      ];
      const res = await api.put({ items });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(allExcept('invitation', 'welcome'));
      expect(store.records).toHaveLength(4);
    });

    it('PUT es idempotente', async () => {
      const body = { items: [setting('welcome'), setting('invitation', true)] };
      const first = await api.put(body);
      const { records } = store;
      const second = await api.put(body);
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(second.body).toEqual(first.body);
      expect(store.records).toEqual(records);
      expect(store.records).toHaveLength(2);
    });
  });

  describe('tipos críticos', () => {
    it.each(['otp', 'password-recovery'])(
      '422 al desactivar %s, sin guardar nada del lote',
      async (eventType) => {
        const res = await api.put({
          items: [setting('welcome'), setting(eventType)],
        });
        expect(res).toMatchObject({
          status: 422,
          code: 'NOTIFICATIONS_CRITICAL_PREFERENCE',
        });
        expect(res.details).toEqual([
          { field: 'items', issue: 'critical_preference', eventType },
        ]);
        expect(store.calls).toEqual([]);
        expect((await api.get()).body).toEqual(allExcept());
      },
    );

    it('una entrada en `details` por cada tipo desactivado', async () => {
      const res = await api.put({
        items: [setting('otp'), setting('password-recovery')],
      });
      expect(res.details).toMatchObject([
        { eventType: 'otp' },
        { eventType: 'password-recovery' },
      ]);
    });

    it('acepta un crítico activado, como lo devuelve el GET', async () => {
      const res = await api.put({
        items: [setting('otp', true), setting('welcome')],
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(allExcept('welcome'));
    });

    it('un registro que desactive un crítico no tiene efecto', async () => {
      store.records = [saved('otp')];
      expect((await api.get()).body).toEqual(allExcept());
    });
  });

  describe('aislamiento', () => {
    const OTHERS: [string, object][] = [
      ['otro usuario del tenant', { userId: 'usuario-b' }],
      ['el mismo usuario en otro tenant', { tenantId: 'tenant-b' }],
    ];

    it.each(OTHERS)('%s ni ve ni cambia las ajenas', async (_l, other) => {
      await api.put({ items: [setting('welcome')] });

      identity = user(other);
      expect((await api.get()).body).toEqual(allExcept());
      const res = await api.put({ items: [setting('invitation')] });
      expect(res.body).toEqual(allExcept('invitation'));

      identity = user();
      expect((await api.get()).body).toEqual(allExcept('welcome'));
    });

    it.each(OTHERS)(
      '404 si el adaptador devuelve las de %s',
      async (_l, other) => {
        store.leaky = true;
        store.records = [saved('welcome', other)];
        for (const res of [
          await api.get(),
          await api.put({ items: [setting('invitation')] }),
        ]) {
          expect(res).toMatchObject({ status: 404, code: 'NOT_FOUND' });
        }
      },
    );

    it('ignora la identidad declarada en cabeceras', async () => {
      const forged = {
        authorization: 'Bearer valor-sintetico',
        cookie: 'session=valor-sintetico',
        'x-user-id': 'usuario-b',
        'x-tenant-id': 'tenant-b',
        'x-membership-id': 'membresia-b',
        'x-scope': 'platform',
      };
      store.records = [
        saved('invitation', { tenantId: 'tenant-b', userId: 'usuario-b' }),
      ];
      const res = await api.put({ items: [setting('welcome')] }, forged);
      expect(res.body).toEqual(allExcept('welcome'));
      expect((await api.get(forged)).body).toEqual(allExcept('welcome'));
      expect(store.calls).toEqual([
        ['save', 'tenant-a', 'usuario-a'],
        ['find', 'tenant-a', 'usuario-a'],
      ]);
    });

    it.each(['tenantId', 'userId'])(
      '400 con %s en el cuerpo',
      async (field) => {
        const res = await api.put({
          items: [setting('welcome')],
          [field]: 'x',
        });
        expect(res).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
        expect(res.details).toEqual([{ field, issue: 'unknown_field' }]);
        expect(store.calls).toEqual([]);
      },
    );
  });

  describe('sesión', () => {
    it('401 sin sesión, aunque el cliente declare una', async () => {
      identity = null;
      const headers = { 'x-user-id': 'usuario-a', 'x-tenant-id': 'tenant-a' };
      for (const res of [
        await api.get(headers),
        await api.put({ items: [] }, headers),
      ]) {
        expect(res).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
      }
      expect(store.calls).toEqual([]);
    });

    it('200 con un contexto self', async () => {
      identity = user({ scope: 'self' });
      expect((await api.get()).status).toBe(200);
    });

    it('403 en plataforma, antes de validar el cuerpo', async () => {
      identity = user({ scope: 'platform', tenantId: null });
      for (const res of [await api.get(), await api.put({ items: [] })]) {
        expect(res).toMatchObject({ status: 403, code: 'FORBIDDEN' });
      }
      expect(store.calls).toEqual([]);
    });
  });

  describe('validación', () => {
    const ofItem = (issue: string, property?: string, index = 0) => ({
      field: 'items',
      issue,
      index,
      ...(property && { property }),
    });

    it.each<[string, unknown, object[]]>([
      ['sin cuerpo', undefined, [{ field: 'items', issue: 'required' }]],
      ['cuerpo lista', [], [{ field: 'body', issue: 'invalid_type' }]],
      ['sin items', {}, [{ field: 'items', issue: 'required' }]],
      [
        'items no es una lista',
        { items: {} },
        [{ field: 'items', issue: 'invalid_type' }],
      ],
      ['lista vacía', { items: [] }, [{ field: 'items', issue: 'blank' }]],
      [
        'lista demasiado larga',
        { items: Array.from({ length: 5 }, () => 'x') },
        [{ field: 'items', issue: 'too_long' }],
      ],
      [
        'elementos que no son objetos',
        { items: [null, 'welcome', []] },
        [0, 1, 2].map((index) => ofItem('invalid_type', undefined, index)),
      ],
      [
        'elemento vacío',
        { items: [{}] },
        ['eventType', 'channel', 'allowed'].map((p) => ofItem('required', p)),
      ],
      [
        'evento fuera del catálogo',
        { items: [setting('campaign')] },
        [ofItem('invalid', 'eventType')],
      ],
      [
        'evento con un nombre heredado de Object',
        { items: [setting('constructor')] },
        [ofItem('invalid', 'eventType')],
      ],
      [
        'canal fuera del catálogo',
        { items: [{ ...setting('welcome'), channel: 'sms' }] },
        [ofItem('invalid', 'channel')],
      ],
      [
        'tipos incorrectos',
        { items: [{ eventType: 1, channel: null, allowed: 'false' }] },
        ['eventType', 'channel', 'allowed'].map((p) =>
          ofItem('invalid_type', p),
        ),
      ],
      [
        'campo desconocido en un elemento',
        { items: [{ ...setting('welcome'), critical: false }] },
        [ofItem('unknown_field', 'critical')],
      ],
      [
        'campos desconocidos: 20 detallados entre todos los elementos',
        {
          items: ['welcome', 'invitation'].map((eventType) => ({
            ...setting(eventType),
            ...Object.fromEntries(
              Array.from({ length: 15 }, (_, i) => [`x${i}`, 1]),
            ),
          })),
        },
        Array.from({ length: 20 }, (_, i) =>
          ofItem('unknown_field', `x${i % 15}`, i < 15 ? 0 : 1),
        ),
      ],
      [
        'combinación repetida, aunque coincida',
        { items: [setting('welcome'), setting('welcome')] },
        [ofItem('duplicate', undefined, 1)],
      ],
      [
        'combinación repetida y contradictoria (L-1)',
        { items: [setting('welcome', true), setting('welcome', false)] },
        [ofItem('duplicate', undefined, 1)],
      ],
      [
        'un inválido junto a un crítico desactivado',
        { items: [setting('otp'), setting('campaign')] },
        [ofItem('invalid', 'eventType', 1)],
      ],
    ])('400: %s', async (_label, body, details) => {
      const res = await api.put(body);
      expect(res).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
      expect(res.details).toEqual(details);
      expect(store.calls).toEqual([]);
    });
  });

  describe('auditoría (BE-12-002)', () => {
    const headers = { 'x-request-id': 'req-1' };
    /** Un solo evento, exacto: ni el valor anterior ni el nuevo. */
    const audited = (event: object) => [
      [
        {
          actor: { type: 'user', id: 'usuario-a' },
          action: 'notification-preference.update',
          resourceType: 'notification-preference',
          resourceId: 'usuario-a',
          tenantId: 'tenant-a',
          companyId: null,
          requestId: 'req-1',
          ...event,
        },
      ],
    ];
    const changed = (...fields: string[]) =>
      audited({
        outcome: 'succeeded',
        changes: fields.map((field) => ({ field, change: 'updated' })),
      });

    it('un evento con las combinaciones que cambian, sea cual sea el valor', async () => {
      await api.put(
        { items: [setting('welcome'), setting('invitation')] },
        headers,
      );
      expect(record.mock.calls).toEqual(
        changed('invitation.email.allowed', 'welcome.email.allowed'),
      );
      record.mockClear();
      // Solo cambia una de las dos enviadas, y en sentido contrario.
      await api.put(
        { items: [setting('welcome', true), setting('invitation')] },
        headers,
      );
      expect(record.mock.calls).toEqual(changed('welcome.email.allowed'));
    });

    it('un contexto self también es el propio usuario', async () => {
      identity = user({ scope: 'self' });
      await api.put({ items: [setting('welcome')] }, headers);
      expect(record.mock.calls).toEqual(changed('welcome.email.allowed'));
    });

    // Las preferencias son de la persona, no de una empresa: con la del actor,
    // otros restringidos a ella verían el evento (12-audit, regla 6).
    it.each([[['empresa-1']], [['empresa-1', 'empresa-2']]])(
      'un actor restringido a %j no pone su empresa',
      async (companyIds) => {
        identity = user({
          companyAccess: { kind: 'restricted', companyIds },
        });
        await api.put({ items: [setting('welcome')] }, headers);
        expect(record.mock.calls).toEqual(changed('welcome.email.allowed'));
        record.mockClear();
        await api.put({ items: [setting('otp')] }, headers);
        expect(record.mock.calls).toEqual(
          audited({ outcome: 'denied', reason: 'critical_preference' }),
        );
      },
    );

    it('sin evento si nada cambia de verdad', async () => {
      // Registrar lo que ya valía por defecto.
      await api.put({ items: [setting('welcome', true)] });
      // Repetir lo guardado.
      store.records = [saved('invitation')];
      await api.put({ items: [setting('invitation')] });
      // Un crítico siempre estuvo permitido, diga lo que diga el registro.
      store.records = [saved('otp')];
      const res = await api.put({ items: [setting('otp', true)] });
      expect(res.status).toBe(200);
      expect(record).not.toHaveBeenCalled();
    });

    it('422 al desactivar un crítico: critical_preference', async () => {
      await api.put({ items: [setting('welcome'), setting('otp')] }, headers);
      expect(record.mock.calls).toEqual(
        audited({ outcome: 'denied', reason: 'critical_preference' }),
      );
    });

    it('403 en plataforma: un solo evento, con actor platform y sin recurso', async () => {
      identity = user({ scope: 'platform', tenantId: null });
      await api.put({ items: [setting('welcome')] }, headers);
      expect(record.mock.calls).toEqual(
        audited({
          actor: { type: 'platform', id: 'usuario-a' },
          tenantId: null,
          resourceId: null,
          outcome: 'denied',
          reason: 'actor_scope_not_allowed',
        }),
      );
    });

    it('404 si el adaptador devuelve las de otro: out_of_scope', async () => {
      store.leaky = true;
      store.records = [saved('welcome', { userId: 'usuario-b' })];
      await api.put({ items: [setting('invitation')] }, headers);
      expect(record.mock.calls).toEqual(
        audited({ outcome: 'denied', reason: 'out_of_scope' }),
      );
    });

    it.each<[string, unknown]>([
      ['sin before', { after: [saved('welcome')] }],
      ['before null', { before: null, after: [saved('welcome')] }],
      ['un before con un registro nulo', { before: [null], after: [] }],
      ['sin after', { before: [] }],
      ['nada', undefined],
    ])(
      '500 sin evento si el adaptador devuelve %s (L-2)',
      async (_label, result) => {
        const save = jest
          .spyOn(store, 'save')
          .mockResolvedValueOnce(result as never);
        const res = await api.put({ items: [setting('welcome')] });
        expect(save).toHaveBeenCalledTimes(1);
        save.mockRestore();
        expect(res).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
        expect(res.details).toBeUndefined();
        expect(record).not.toHaveBeenCalled();
      },
    );

    it('sin evento al leer, sin sesión, con un cuerpo inválido ni si falla al guardar', async () => {
      await api.get();
      await api.put({ items: [] });
      identity = null;
      await api.put({ items: [setting('welcome')] });
      identity = user({
        companyAccess: { kind: 'restricted', companyIds: [] },
      });
      await api.put({ items: [setting('welcome')] });
      identity = user({ scope: 'platform', tenantId: null });
      await api.get();
      identity = user();
      const save = jest
        .spyOn(store, 'save')
        .mockRejectedValueOnce(new Error('caída'));
      expect((await api.put({ items: [setting('welcome')] })).status).toBe(500);
      save.mockRestore();
      expect(record).not.toHaveBeenCalled();
    });

    it('un fallo de la auditoría no cambia la respuesta', async () => {
      record.mockRejectedValue(new Error('sink caído'));
      const res = await api.put({ items: [setting('welcome')] });
      expect(res.body).toEqual(allExcept('welcome'));
      expect((await api.put({ items: [setting('otp')] })).status).toBe(422);
      expect(record).toHaveBeenCalledTimes(2);
    });
  });

  describe('runtime sin persistencia', () => {
    it('503 con sesión en ambas rutas', async () => {
      for (const res of [
        await runtime.get(),
        await runtime.put({ items: [setting('welcome')] }),
      ]) {
        expect(res).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
      }
    });
  });

  it('el documento OpenAPI declara el catálogo y la forma', () => {
    const path = buildOpenApiDocument(api.app).paths[
      '/notification-preferences'
    ];
    const items = {
      properties: {
        items: {
          items: {
            required: ['eventType', 'channel', 'allowed', 'critical'],
            properties: {
              eventType: {
                enum: ['otp', 'password-recovery', 'invitation', 'welcome'],
              },
              channel: { enum: ['email'] },
            },
          },
        },
      },
    };
    for (const operation of [path?.get, path?.put] as OperationObject[]) {
      expect(operation.responses['200']).toMatchObject({
        content: { 'application/json': { schema: items } },
      });
    }
    expect(path?.put?.requestBody).toMatchObject({
      content: {
        'application/json': {
          schema: { properties: { items: { minItems: 1, maxItems: 4 } } },
        },
      },
    });
  });
});
