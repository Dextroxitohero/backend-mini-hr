import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { JsonLogger } from '@app/common';
import {
  MessageRepository,
  ProcessedEventStore,
  ProviderMessageLocator,
} from '@app/notifications';
import type {
  MessageTransition,
  NotificationMessageRecord,
} from '@app/notifications';
import { ApiModule } from '../../../api.module';
import { configureHttpApp } from '../../../http-app';
import { HandleEmailEventUseCase } from './handle-email-event.use-case';
import { WebhookRejectionLog } from './webhook-rejection-log';

const KEY = randomBytes(24);
const SECRET = `whsec_${KEY.toString('base64')}`;
const PATH = '/webhooks/email-provider';
/** Escrito aquí, no importado: el test fija el límite documentado. */
const MAX_BYTES = 65_536;
const TO = 'persona.privada@empresa.example';
const PROVIDER_ID = '56761188-7520-42d8-8898-ff6fc54ce618';
const CREATED_AT = '2026-12-31T18:30:05.126Z';
const MINUTE = 60_000;
/** `created_at` de hace `ms`; negativo, en el futuro. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const message = (
  overrides: Partial<NotificationMessageRecord> = {},
): NotificationMessageRecord => ({
  id: randomUUID(),
  tenantId: 'tenant-a',
  companyId: null,
  userId: 'usuario-a',
  channel: 'email',
  eventType: 'welcome',
  templateCode: 'welcome',
  templateVersion: 1,
  recipient: 'p***@e***.example',
  idempotencyKey: randomUUID(),
  retryOf: null,
  status: 'sent',
  retryable: false,
  failureReason: null,
  attempts: 2,
  provider: 'resend',
  providerMessageId: PROVIDER_ID,
  createdAt: new Date('2026-12-31T18:30:00.000Z'),
  sentAt: new Date('2026-12-31T18:30:01.000Z'),
  deliveredAt: null,
  ...overrides,
});

/** Registro en memoria: solo existe en este spec. */
class InMemoryMessages {
  rows: NotificationMessageRecord[] = [];

  readonly findByProviderMessageId = jest.fn((provider: string, id: string) =>
    Promise.resolve(
      this.rows.find(
        (r) => r.provider === provider && r.providerMessageId === id,
      ) ?? null,
    ),
  );

  readonly transition = jest.fn(
    (tenantId: string, key: string, { from, changes }: MessageTransition) => {
      const index = this.rows.findIndex(
        (r) =>
          r.tenantId === tenantId &&
          r.idempotencyKey === key &&
          from.includes(r.status),
      );
      if (index < 0) return Promise.resolve(null);
      this.rows[index] = { ...this.rows[index], ...changes };
      return Promise.resolve(this.rows[index]);
    },
  );
}

/** Avisos atendidos en memoria: solo existe en este spec. */
class InMemoryEvents implements ProcessedEventStore {
  readonly keys = new Set<string>();

  readonly has = jest.fn((provider: string, id: string) =>
    Promise.resolve(this.keys.has(`${provider}/${id}`)),
  );

  readonly add = jest.fn((provider: string, id: string) => {
    this.keys.add(`${provider}/${id}`);
    return Promise.resolve();
  });
}

interface Options {
  readonly secret?: string;
  /** `false`: los adaptadores de runtime. */
  readonly persistence?: boolean;
}

let app: NestExpressApplication;
let base: string;
let store: InMemoryMessages;
let events: InMemoryEvents;
let lines: string[];
/** Reloj del muestreo de rechazos. */
let clock = 0;

async function start({ secret, persistence = true }: Options): Promise<void> {
  store = new InMemoryMessages();
  events = new InMemoryEvents();
  lines = [];
  const logger = new JsonLogger({
    service: 'api',
    levels: ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'],
    write: (line) => lines.push(line),
  });
  const builder = Test.createTestingModule({
    imports: [
      ApiModule.forRoot({
        DATABASE_URL: 'postgresql://127.0.0.1:1/sintetica',
        REDIS_URL: 'redis://127.0.0.1:1/0',
        API_READINESS_TIMEOUT_MS: 100,
        EMAIL_WEBHOOK_SECRET: secret,
      }),
    ],
  });
  builder
    .overrideProvider(WebhookRejectionLog)
    .useValue(new WebhookRejectionLog(() => clock));
  if (persistence) {
    builder
      .overrideProvider(MessageRepository)
      .useValue(store)
      .overrideProvider(ProviderMessageLocator)
      .useValue(store)
      .overrideProvider(ProcessedEventStore)
      .useValue(events);
  }
  app = (await builder.compile()).createNestApplication<NestExpressApplication>(
    { logger },
  );
  configureHttpApp(app, { NODE_ENV: 'test' }, logger);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
}

const eventBody = (
  type = 'email.delivered',
  data: object = {},
  createdAt: unknown = CREATED_AT,
): string =>
  // Espacios a propósito: volver a serializar el JSON cambiaría la firma.
  `{ "type": "${type}",  "created_at": ${JSON.stringify(createdAt)}, "data": ${JSON.stringify(
    { email_id: PROVIDER_ID, to: [TO], subject: `Hola ${TO}`, ...data },
  )} }`;

function signatureHeaders(
  body: string,
  { id = `msg_${randomUUID()}`, offset = 0, key = KEY } = {},
): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000) + offset);
  const mac = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return {
    'content-type': 'application/json',
    'svix-id': id,
    'svix-timestamp': timestamp,
    'svix-signature': `v1,${mac}`,
  };
}

async function post(
  body: string,
  headers: Record<string, string> = signatureHeaders(body),
  path = PATH,
) {
  const res = await fetch(`${base}${path}`, { method: 'POST', body, headers });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

/** Resultado que quedó en el log de cada aviso. */
const logged = () =>
  lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(({ msg }) => String(msg).includes('viso de correo'))
    .map(({ result }) => result);

describe('POST /webhooks/email-provider', () => {
  beforeAll(() => start({ secret: SECRET }));
  afterAll(() => app.close());

  beforeEach(() => {
    store.rows = [message()];
    events.keys.clear();
    clock += MINUTE;
    lines.length = 0;
    jest.clearAllMocks();
  });

  describe('firma', () => {
    it('válida: 204 sin cuerpo ni sesión, y aplica el aviso', async () => {
      const res = await post(eventBody());
      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(store.rows[0]).toMatchObject({
        status: 'delivered',
        deliveredAt: new Date(CREATED_AT),
        attempts: 2,
      });
    });

    it('varias firmas en la cabecera, durante la rotación del secreto', async () => {
      const body = eventBody();
      const headers = signatureHeaders(body);
      const old = signatureHeaders(body, { key: randomBytes(24) });
      headers['svix-signature'] =
        `${old['svix-signature']} ${headers['svix-signature']}`;
      expect((await post(body, headers)).status).toBe(204);
      expect(store.rows[0].status).toBe('delivered');
    });

    it('todo rechazo es el mismo 401, sin tocar el registro ni decir el motivo', async () => {
      const body = eventBody();
      const valid = signatureHeaders(body);
      const without = (name: string) =>
        Object.fromEntries(Object.entries(valid).filter(([k]) => k !== name));
      const attempts: [string, string, Record<string, string>][] = [
        ['mismatch', body, signatureHeaders(body, { key: randomBytes(24) })],
        ['mismatch', body.replace('delivered', 'bounced'), valid],
        // Mismo JSON, otros bytes.
        ['mismatch', JSON.stringify(JSON.parse(body)), valid],
        ['mismatch', 'no es json', valid],
        ['expired', body, signatureHeaders(body, { offset: -310 })],
        ['expired', body, signatureHeaders(body, { offset: 310 })],
        ['missing', body, without('svix-id')],
        ['missing', body, without('svix-timestamp')],
        ['missing', body, without('svix-signature')],
      ];
      const expected: string[] = [];
      for (const [reason, content, headers] of attempts) {
        clock += MINUTE;
        const res = await post(content, {
          ...headers,
          'x-request-id': 'req-sintetico',
        });
        expect(res.status).toBe(401);
        expect(JSON.parse(res.text)).toEqual({
          error: {
            code: 'UNAUTHENTICATED',
            message: 'Se requiere una sesión válida.',
            requestId: 'req-sintetico',
          },
        });
        expected.push(`signature_${reason}`);
      }
      expect(logged()).toEqual(expected);
      expect(events.has).not.toHaveBeenCalled();
      expect(store.findByProviderMessageId).not.toHaveBeenCalled();
      expect(store.transition).not.toHaveBeenCalled();
    });

    it('un cuerpo que no es UTF-8 se firma por sus bytes (L-1)', async () => {
      const bytes = Buffer.concat([
        Buffer.from(eventBody('email.nuevo')),
        Buffer.from([0xff]),
      ]);
      const id = 'msg_bytes';
      const timestamp = String(Math.floor(Date.now() / 1000));
      const sign = (content: Buffer) =>
        createHmac('sha256', KEY)
          .update(Buffer.concat([Buffer.from(`${id}.${timestamp}.`), content]))
          .digest('base64');
      const send = (mac: string) =>
        fetch(`${base}${PATH}`, {
          method: 'POST',
          body: bytes,
          headers: {
            'svix-id': id,
            'svix-timestamp': timestamp,
            'svix-signature': `v1,${mac}`,
          },
        }).then(({ status }) => status);
      await expect(send(sign(bytes))).resolves.toBe(204);
      const decoded = Buffer.from(bytes.toString('utf8'));
      await expect(send(sign(decoded))).resolves.toBe(401);
    });

    it('los rechazos repetidos salen una vez por minuto y motivo, con la cuenta (L-5)', async () => {
      const body = eventBody();
      const bad = signatureHeaders(body, { key: randomBytes(24) });
      for (let i = 0; i < 20; i++) {
        expect((await post(body, bad)).status).toBe(401);
      }
      expect((await post(body, {})).status).toBe(401);
      expect(logged()).toEqual(['signature_mismatch', 'signature_missing']);
      clock += MINUTE;
      await post(body, bad);
      expect(logged()).toHaveLength(3);
      expect(lines.join()).toContain('"omitted":19');
      // Nada más por petición, salvo el log de acceso y lo que va a `debug`.
      const loud = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter(({ level }) => ['warn', 'error'].includes(String(level)));
      expect(loud).toHaveLength(3);
    });

    it('comprueba la firma antes de interpretar el cuerpo', async () => {
      // El parser JSON de Nest respondería 400.
      const res = await post('{roto', {
        ...signatureHeaders('otro'),
        'content-type': 'application/json',
      });
      expect(res.status).toBe(401);
    });

    it.each(['text/plain', 'application/x-www-form-urlencoded'])(
      'lee los bytes sea cual sea el Content-Type (%s)',
      async (type) => {
        const body = eventBody();
        const headers = { ...signatureHeaders(body), 'content-type': type };
        expect((await post(body, headers)).status).toBe(204);
        expect(store.rows[0].status).toBe('delivered');
      },
    );

    it.each([`${PATH}/`, '/Webhooks/Email-Provider', `${PATH}?x=1`])(
      'la misma ruta escrita como %s recibe también los bytes',
      async (path) => {
        const body = eventBody();
        expect((await post(body, signatureHeaders(body), path)).status).toBe(
          204,
        );
      },
    );
  });

  describe('cuerpo', () => {
    const padded = (bytes: number) => {
      const empty = eventBody('email.delivered', { pad: '' });
      const pad = 'x'.repeat(bytes - Buffer.byteLength(empty));
      return eventBody('email.delivered', { pad });
    };

    it('acepta el máximo y rechaza un byte más, aunque esté firmado', async () => {
      expect((await post(padded(MAX_BYTES))).status).toBe(204);
      store.rows = [message()];
      const res = await post(padded(MAX_BYTES + 1));
      expect(res.status).toBe(413);
      expect(JSON.parse(res.text)).toMatchObject({
        error: { code: 'PAYLOAD_TOO_LARGE' },
      });
      expect(store.rows[0].status).toBe('sent');
    });

    it('también sin Content-Length', async () => {
      const body = padded(MAX_BYTES + 1);
      const status = await new Promise((resolve, reject) => {
        const req = request(
          `${base}${PATH}`,
          { method: 'POST', headers: signatureHeaders(body), agent: false },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
        req.write(body.slice(0, 10));
        req.end(body.slice(10));
      });
      expect(status).toBe(413);
      expect(store.transition).not.toHaveBeenCalled();
    });

    it('no descomprime', async () => {
      const body = eventBody();
      const res = await post(body, {
        ...signatureHeaders(body),
        'content-encoding': 'gzip',
      });
      expect(res.status).toBe(415);
    });

    it.each(['no es json', 'null', '{"type":"email.delivered"}'])(
      'firmado pero sin sentido (%s): 204 sin cambios',
      async (body) => {
        expect((await post(body)).status).toBe(204);
        expect(logged()).toEqual(['ignored_event']);
        expect(store.transition).not.toHaveBeenCalled();
      },
    );

    it.each([
      '/api/v1/roles',
      '/webhooks',
      '/webhooks/otro',
      `${PATH}/otro`,
      `${PATH}-2`,
    ])('las demás rutas siguen con el parser JSON: %s (L-2)', async (path) => {
      const res = await post(
        '{roto',
        { 'content-type': 'application/json' },
        path,
      );
      // Con los bytes crudos respondería 404 o 401.
      expect(res.status).toBe(400);
    });
  });

  describe('idempotencia', () => {
    /** Cada tipo que cambia un estado, repetido desde cada estado de partida. */
    describe.each([
      'email.delivered',
      'email.bounced',
      'email.failed',
      'email.suppressed',
    ])('%s repetido', (type) => {
      it.each(['queued', 'sent', 'delivered', 'failed'] as const)(
        'desde %s: se atiende una vez y su clave queda guardada',
        async (status) => {
          store.rows = [message({ status })];
          const body = eventBody(type);
          const id = `msg_${randomUUID()}`;
          await post(body, signatureHeaders(body, { id }));
          const after = store.rows[0];
          // También si no cambió nada (L-2).
          expect([...events.keys]).toEqual([`resend/${id}`]);
          for (const offset of [0, 5]) {
            const again = signatureHeaders(body, { id, offset });
            expect((await post(body, again)).status).toBe(204);
          }
          expect(store.transition).toHaveBeenCalledTimes(1);
          expect(store.rows).toEqual([after]);
          expect(logged().slice(1)).toEqual(['repeated', 'repeated']);
        },
      );
    });

    it('un aviso repetido responde 204 sin volver a transicionar', async () => {
      const body = eventBody();
      const id = 'msg_repetido';
      await post(body, signatureHeaders(body, { id }));
      // Aunque el estado volviera a admitirlo.
      store.rows = [message()];
      // El reintento lleva otra hora y otra firma.
      const again = await post(body, signatureHeaders(body, { id, offset: 5 }));
      expect(again.status).toBe(204);
      expect(store.transition).toHaveBeenCalledTimes(1);
      expect(store.rows[0].status).toBe('sent');
      expect(logged()).toEqual(['applied', 'repeated']);
      expect([...events.keys]).toEqual(['resend/msg_repetido']);
    });

    it('un aviso reciente ya atendido da 204, aunque su mensaje ya no aparezca (Q-2)', async () => {
      const body = eventBody('email.delivered', {}, ago(0));
      const headers = signatureHeaders(body);
      expect((await post(body, headers)).status).toBe(204);
      store.rows = [];
      expect((await post(body, headers)).status).toBe(204);
      expect(logged()).toEqual(['applied', 'repeated']);
    });

    it('dos copias a la vez solo cambian el estado una vez', async () => {
      const body = eventBody();
      const headers = signatureHeaders(body);
      const replies = await Promise.all([
        post(body, headers),
        post(body, headers),
      ]);
      expect(replies.map(({ status }) => status)).toEqual([204, 204]);
      expect(logged().filter((result) => result === 'applied')).toHaveLength(1);
    });

    it.each(['has', 'add'] as const)(
      'si falla el registro de avisos (%s): 503, y el reintento se atiende',
      async (method) => {
        const body = eventBody();
        const headers = signatureHeaders(body);
        events[method].mockRejectedValueOnce(new Error(`fallo con ${TO}`));
        const res = await post(body, headers);
        expect(res.status).toBe(503);
        expect(res.text).not.toContain(TO);
        expect((await post(body, headers)).status).toBe(204);
        expect(store.rows[0].status).toBe('delivered');
        expect(lines.join()).not.toContain(TO);
      },
    );

    it('si falla la transición: 503 sin dar el aviso por atendido', async () => {
      const body = eventBody();
      const headers = signatureHeaders(body);
      store.transition.mockRejectedValueOnce(new Error(`fallo con ${TO}`));
      expect((await post(body, headers)).status).toBe(503);
      expect(events.keys.size).toBe(0);
      expect((await post(body, headers)).status).toBe(204);
      expect(store.rows[0].status).toBe('delivered');
      expect(logged()).toEqual(['error', 'applied']);
      expect(lines.join()).not.toContain(TO);
    });
  });

  describe('transiciones', () => {
    /** Ni un rebote temporal es reintentable: la dirección ya se borró (F-6). */
    const soft = { bounce: { type: 'Transient', subType: 'MailboxFull' } };
    const hard = { bounce: { type: 'Permanent', subType: 'General' } };

    it.each<[string, object, Partial<NotificationMessageRecord>, object]>([
      [
        'email.bounced',
        hard,
        {},
        { failureReason: 'bounced', retryable: false },
      ],
      [
        'email.bounced',
        soft,
        {},
        { failureReason: 'bounced', retryable: false },
      ],
      [
        'email.bounced',
        soft,
        { status: 'queued' },
        { failureReason: 'bounced', retryable: false },
      ],
      ['email.failed', {}, {}, { failureReason: 'rejected', retryable: false }],
      [
        'email.suppressed',
        {},
        {},
        { failureReason: 'suppressed', retryable: false },
      ],
    ])('%s %j desde %j: failed', async (type, data, row, expected) => {
      store.rows = [message(row)];
      expect((await post(eventBody(type, data))).status).toBe(204);
      expect(store.rows[0]).toEqual({
        ...store.rows[0],
        ...row,
        status: 'failed',
        attempts: 2,
        sentAt: new Date('2026-12-31T18:30:01.000Z'),
        deliveredAt: null,
        ...expected,
      });
      expect(logged()).toEqual(['applied']);
    });

    it.each<[string, Partial<NotificationMessageRecord>]>([
      ['email.delivered', { status: 'queued' }],
      ['email.delivered', { status: 'failed', failureReason: 'bounced' }],
      ['email.delivered', { status: 'delivered', deliveredAt: new Date(0) }],
      ['email.bounced', { status: 'delivered', deliveredAt: new Date(0) }],
      ['email.bounced', { status: 'failed', failureReason: 'rejected' }],
      ['email.failed', { status: 'delivered', deliveredAt: new Date(0) }],
    ])('%s desde %j se ignora con 204', async (type, row) => {
      const before = message(row);
      store.rows = [before];
      expect((await post(eventBody(type))).status).toBe(204);
      expect(store.rows).toEqual([before]);
      expect(logged()).toEqual(['invalid_transition']);
    });

    it.each([
      'email.sent',
      'email.complained',
      'email.delivery_delayed',
      'email.nuevo',
    ])('%s no cambia el estado', async (type) => {
      const before = store.rows[0];
      expect((await post(eventBody(type))).status).toBe(204);
      expect(store.rows).toEqual([before]);
      expect(logged()).toEqual(['ignored_event']);
      expect(events.add).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<NotificationMessageRecord>]>([
      ['otro id del proveedor', { providerMessageId: 'otro' }],
      ['otro proveedor', { provider: 'otro' }],
    ])(
      'mensaje desconocido (%s): 204, y se puede repetir más tarde',
      async (_label, row) => {
        store.rows = [message(row)];
        const body = eventBody();
        const headers = signatureHeaders(body);
        expect((await post(body, headers)).status).toBe(204);
        expect(logged()).toEqual(['unknown_message']);
        expect(store.transition).not.toHaveBeenCalled();

        store.rows = [message()];
        await post(body, headers);
        expect(store.rows[0].status).toBe('delivered');
      },
    );

    describe('mensaje desconocido, según created_at (M-1)', () => {
      const NOW = new Date('2026-12-31T20:00:00.000Z');
      const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
      beforeEach(() => {
        store.rows = [];
        // Solo `Date`: la red usa los temporizadores reales.
        jest.useFakeTimers({
          now: NOW,
          doNotFake: [
            'hrtime',
            'nextTick',
            'performance',
            'queueMicrotask',
            'setImmediate',
            'clearImmediate',
            'setInterval',
            'clearInterval',
            'setTimeout',
            'clearTimeout',
          ],
        });
      });
      afterEach(() => {
        jest.useRealTimers();
      });

      it.each<[string, unknown, number, string]>([
        ['recién ocurrido', at(0), 503, 'early_event'],
        ['hace 15 min menos 1 ms', at(15 * MINUTE - 1), 503, 'early_event'],
        ['hace 15 min justos', at(15 * MINUTE), 204, 'unknown_message'],
        ['hace 28 h', at(28 * 60 * MINUTE), 204, 'unknown_message'],
        ['5 min en el futuro', at(-5 * MINUTE), 503, 'early_event'],
        [
          '5 min y 1 ms en el futuro',
          at(-5 * MINUTE - 1),
          204,
          'unknown_message',
        ],
        ['ausente', null, 204, 'unknown_message'],
        ['un número', NOW.getTime(), 204, 'unknown_message'],
        ['otro formato', '31/12/2026 20:00', 204, 'unknown_message'],
        ['sin zona', '2026-12-31T20:00:00', 204, 'unknown_message'],
        ['con otra zona', '2026-12-31T14:00:00-06:00', 503, 'early_event'],
      ])('%s: %#', async (_name, createdAt, status, result) => {
        const body = eventBody('email.delivered', {}, createdAt);
        const res = await post(body, signatureHeaders(body, { id: 'msg_m1' }));
        expect(res.status).toBe(status);
        if (status === 503) {
          expect(JSON.parse(res.text)).toMatchObject({
            error: { code: 'SERVICE_UNAVAILABLE' },
          });
        }
        expect(logged()).toEqual([result]);
        // En ningún caso se da por atendido.
        expect(events.add).not.toHaveBeenCalled();
        expect(store.transition).not.toHaveBeenCalled();
        const output = lines.join('\n');
        for (const text of [TO, PROVIDER_ID, '"level":"error"']) {
          expect(output).not.toContain(text);
        }
      });

      it('la hora de la firma no cuenta: un reintento tardío recién firmado da 204', async () => {
        const body = eventBody('email.delivered', {}, at(30 * MINUTE));
        const headers = signatureHeaders(body);
        expect(headers['svix-timestamp']).toBe(String(NOW.getTime() / 1000));
        expect((await post(body, headers)).status).toBe(204);
      });

      it.each<[string, string, string, number]>([
        ['aviso reciente de un correo antiguo', at(0), at(60 * MINUTE), 503],
        ['aviso antiguo de un correo reciente', at(60 * MINUTE), at(0), 204],
      ])(
        'cuenta la hora del aviso, no data.created_at (Q-2): %s',
        async (_name, createdAt, emailCreatedAt, status) => {
          const data = { created_at: emailCreatedAt };
          const body = eventBody('email.delivered', data, createdAt);
          expect((await post(body)).status).toBe(status);
        },
      );

      it('el reintento se aplica cuando el Worker ya guardó el id', async () => {
        const body = eventBody('email.delivered', {}, at(0));
        const headers = signatureHeaders(body);
        expect((await post(body, headers)).status).toBe(503);
        store.rows = [message()];
        expect((await post(body, headers)).status).toBe(204);
        expect(store.rows[0].status).toBe('delivered');
        expect(logged()).toEqual(['early_event', 'applied']);
      });

      it.each(['email.sent', 'email.nuevo'])(
        'un aviso que no cambia nada (%s) da 204 aunque sea reciente',
        async (type) => {
          const body = eventBody(type, {}, at(0));
          expect((await post(body)).status).toBe(204);
        },
      );
    });

    it('solo cambia el mensaje de ese id, con su tenant, diga lo que diga el cuerpo', async () => {
      const other = message({ tenantId: 'tenant-b', providerMessageId: 'x' });
      const own = message();
      store.rows = [other, own];
      await post(
        eventBody('email.delivered', {
          tenantId: 'tenant-b',
          tags: { tenantId: 'tenant-b', messageId: other.id },
        }),
      );
      expect(store.rows[0]).toEqual(other);
      expect(store.rows[1].status).toBe('delivered');
      expect(store.transition.mock.calls).toEqual([
        ['tenant-a', own.idempotencyKey, expect.anything()],
      ]);
    });
  });

  it('un error inesperado da 500 y queda en error, no en debug (Q-2)', async () => {
    jest
      .spyOn(app.get(HandleEmailEventUseCase, { strict: false }), 'execute')
      .mockRejectedValueOnce(new TypeError('fallo sintético'));
    const res = await post(eventBody());
    expect(res.status).toBe(500);
    expect(JSON.parse(res.text)).toMatchObject({
      error: { code: 'INTERNAL_ERROR' },
    });
    const failures = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ msg }) => msg === 'request failed');
    expect(failures).toMatchObject([{ level: 'error', status: 500 }]);
  });

  it('el log solo lleva el id del aviso, su tipo y el resultado', async () => {
    const body = eventBody('email.bounced', { bounce: { message: TO } });
    const headers = signatureHeaders(body, { id: 'msg_log' });
    await post(body, headers);
    await post(body, { ...headers, 'svix-signature': 'v1,falsa' });

    const own = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ context }) =>
        ['WebhookRejectionLog', 'HandleEmailEventUseCase'].includes(
          String(context),
        ),
      )
      .map((entry) =>
        Object.fromEntries(
          Object.entries(entry).filter(
            ([key]) =>
              !['time', 'level', 'service', 'context', 'requestId'].includes(
                key,
              ),
          ),
        ),
      );
    expect(own).toEqual([
      {
        msg: 'Aviso de correo',
        eventId: 'msg_log',
        type: 'email.bounced',
        result: 'applied',
      },
      {
        msg: 'Aviso de correo rechazado',
        result: 'signature_mismatch',
        omitted: expect.any(Number) as number,
      },
    ]);
    const output = lines.join('\n');
    for (const secret of [
      TO,
      PROVIDER_ID,
      headers['svix-signature'],
      headers['svix-timestamp'],
      'v1,falsa',
      SECRET,
      KEY.toString('base64'),
    ]) {
      expect(output).not.toContain(secret);
    }
  });

  it('no sale en el OpenAPI', async () => {
    const res = await fetch(`${base}/api/v1/openapi.json`);
    expect(await res.text()).not.toContain('webhooks');
  });

  it('no admite otros métodos ni está bajo /api/v1', async () => {
    const body = eventBody();
    expect((await fetch(`${base}${PATH}`)).status).toBe(404);
    expect(
      (await post(body, signatureHeaders(body), `/api/v1${PATH}`)).status,
    ).toBe(404);
  });
});

describe('sin EMAIL_WEBHOOK_SECRET', () => {
  beforeAll(() => start({}));
  afterAll(() => app.close());

  it('avisa al arrancar', () => {
    expect(lines.join()).toContain('Sin EMAIL_WEBHOOK_SECRET');
  });

  it('responde 503 a cualquier aviso, también al firmado con una clave vacía', async () => {
    store.rows = [message()];
    const body = eventBody();
    for (const headers of [
      signatureHeaders(body),
      signatureHeaders(body, { key: Buffer.alloc(0) }),
      {},
    ]) {
      const res = await post(body, headers);
      expect(res.status).toBe(503);
      expect(JSON.parse(res.text)).toMatchObject({
        error: { code: 'SERVICE_UNAVAILABLE' },
      });
    }
    expect(store.transition).not.toHaveBeenCalled();
    // Muestreado: una línea, no una por petición (L-5).
    expect(logged()).toEqual(['no_secret']);
    expect(lines.join()).not.toContain('"level":"error"');
  });
});

describe('runtime, sin persistencia', () => {
  beforeAll(() => start({ secret: SECRET, persistence: false }));
  afterAll(() => app.close());

  it('no avisa de que falta el secreto', () => {
    expect(lines.join()).not.toContain('EMAIL_WEBHOOK_SECRET');
  });

  it('204 con firma válida, también repetido, sin guardar nada; 401 sin firma', async () => {
    const body = eventBody();
    const headers = signatureHeaders(body);
    expect((await post(body, headers)).status).toBe(204);
    expect((await post(body, headers)).status).toBe(204);
    expect(logged()).toEqual(['unknown_message', 'unknown_message']);
    expect((await post(body, {})).status).toBe(401);
  });

  it('503 con un aviso reciente: Resend lo reintentará', async () => {
    const body = eventBody('email.delivered', {}, ago(0));
    expect((await post(body)).status).toBe(503);
  });

  it('el adaptador de avisos no guarda', async () => {
    const runtime = app.get<ProcessedEventStore>(ProcessedEventStore, {
      strict: false,
    });
    await runtime.add('resend', 'msg_a');
    await expect(runtime.has('resend', 'msg_a')).resolves.toBe(false);
  });
});

afterAll(() => {
  Logger.overrideLogger(true);
});
