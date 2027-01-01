import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { RequestContext } from '@app/common';
import type { Queue } from 'bullmq';
import { EMAIL_QUEUE, EmailQueueProducer } from './email-queue';
import type { EmailJobRequest } from './email-job';
import {
  CodeTemplateRenderer,
  EMAIL_TEMPLATE_VERSIONS,
} from './email-templates';
import type { EmailTemplateCode } from './email-templates';
import { EmailSendError } from './email-send-error';
import { WebhookSignatureVerifier } from './webhook-signature';

/**
 * Matriz final del módulo (BE-07-011). La de reintentos está en
 * `email.processor.spec.ts` y la del webhook repetido en `email-webhook.spec.ts`:
 * usan el processor y la ruta reales.
 */

const HOST = 'https://app.example.invalid';
type Values = Readonly<Record<string, string>>;
const TEMPLATES: Readonly<
  Record<EmailTemplateCode, { variables: Values; secrets: Values }>
> = {
  otp: { variables: { firstName: 'Ana' }, secrets: { otp: '012345' } },
  invitation: {
    variables: { firstName: 'Ana', companyName: 'Acero' },
    secrets: { invitationUrl: `${HOST}/i?t=x` },
  },
  welcome: {
    variables: { firstName: 'Ana', companyName: 'Acero', loginUrl: HOST },
    secrets: {},
  },
  'password-recovery': {
    variables: { firstName: 'Ana' },
    secrets: { resetUrl: `${HOST}/r?t=x` },
  },
};

/** Carga y qué le pasa en un nombre. Cualquier otro campo la rechaza siempre. */
const INJECTIONS: [string, string, 'escapada' | 'rechazada'][] = [
  ['etiqueta', '<script>alert(1)</script>', 'escapada'],
  ['imagen con evento', '<img src=x onerror=alert(1)>', 'escapada'],
  ['cierre de atributo', '"><b onclick="x', 'escapada'],
  ['comilla simple', `' onmouseover='x`, 'escapada'],
  ['entidad', '&lt;b&gt;', 'escapada'],
  ['plantilla', '{{constructor}} ${x}', 'escapada'],
  ['cabecera en el asunto', 'Ana\r\nBcc: x', 'rechazada'],
  ['separador Unicode', 'Ana\u2028x', 'rechazada'],
  ['nulo', 'Ana\0', 'rechazada'],
  ['texto invertido', 'Ana\u202egnp', 'rechazada'],
  ['marca árabe', 'Ana\u061cx', 'rechazada'],
  ['enlace javascript', 'javascript://x', 'rechazada'],
  ['URL', 'https://malo.invalid/x', 'rechazada'],
  ['dominio', 'Premio malo.com', 'rechazada'],
  ['IPv4', '192.168.1.1/login', 'rechazada'],
  ['dominio con emoji', '💩.la', 'rechazada'],
  ['invisible', '\u200b\u3164', 'rechazada'],
];

describe.each(Object.keys(TEMPLATES) as EmailTemplateCode[])(
  'plantilla %s × inyección',
  (template) => {
    const { variables, secrets } = TEMPLATES[template];
    const tags = (html: string) => html.match(/<[^>]*>/g);
    const render = (group: string, field: string, value: string) =>
      new CodeTemplateRenderer().render({
        template,
        templateVersion: EMAIL_TEMPLATE_VERSIONS[template],
        variables,
        secrets,
        [group]: {
          ...(group === 'variables' ? variables : secrets),
          [field]: value,
        },
      });
    const fields = [
      ...Object.keys(variables).map((field) => ['variables', field]),
      ...Object.keys(secrets).map((field) => ['secrets', field]),
    ];

    describe.each(fields)('%s.%s', (group, field) => {
      it.each(INJECTIONS)('%s', (_name, payload, inName) => {
        if (/Name$/.test(field) && inName === 'escapada') {
          const { subject, html } = render(group, field, payload);
          expect(tags(html)).toEqual(tags(render(group, field, 'Ana').html));
          expect(subject).not.toMatch(/\p{Cc}/u);
          return;
        }
        // Un enlace https válido solo es una carga en un nombre.
        if (/Url$/.test(field) && payload.startsWith('https://')) {
          expect(render(group, field, payload).text).toContain(payload);
          return;
        }
        let error: unknown;
        try {
          render(group, field, payload);
        } catch (thrown) {
          error = thrown;
        }
        expect(error).toBeInstanceOf(EmailSendError);
        expect(error).toMatchObject({ code: 'invalid_job', retryable: false });
        expect((error as Error).message).not.toContain(payload);
      });
    });
  },
);

describe('firma simulada', () => {
  const NOW = new Date('2026-12-31T12:00:00.000Z');
  const key = randomBytes(32);
  const body = Buffer.from('{"type":"email.delivered"}');
  const verifier = new WebhookSignatureVerifier(
    `whsec_${key.toString('base64')}`,
  );
  const sign = (timestamp: string, signingKey = key) =>
    `v1,${createHmac('sha256', signingKey)
      .update(`msg_a.${timestamp}.`)
      .update(body)
      .digest('base64')}`;
  const good = (timestamp: string) => sign(timestamp);
  const bad = (timestamp: string) => sign(timestamp, randomBytes(32));

  const SIGNATURES: [string, (timestamp: string) => string, boolean][] = [
    ['válida', good, true],
    ['de otra clave', bad, false],
    ['varias, con la válida al principio', (t) => `${good(t)} ${bad(t)}`, true],
    ['varias, con la válida al final', (t) => `${bad(t)} ${good(t)}`, true],
    ['varias, ninguna válida', (t) => `${bad(t)} ${bad(t)}`, false],
    ['válida, pero con otra versión', (t) => `v2${good(t).slice(2)}`, false],
  ];

  describe.each([
    ['al momento', 0, true],
    ['de hace 5 min', -300, true],
    ['caducada', -301, false],
    ['5 min en el futuro', 300, true],
    ['futura', 301, false],
  ])('hora %s', (_time, offset, inWindow) => {
    it.each(SIGNATURES)('firma %s', (_name, signature, matches) => {
      const timestamp = String(NOW.getTime() / 1000 + offset);
      const { result } = verifier.verify(
        { id: 'msg_a', timestamp, signature: signature(timestamp), body },
        NOW,
      );
      expect(result).toBe(
        !inWindow ? 'expired' : matches ? 'valid' : 'mismatch',
      );
    });
  });
});

describe('deduplicación de jobs', () => {
  const first = randomUUID();
  const request: EmailJobRequest = {
    idempotencyKey: first,
    to: 'persona@example.invalid',
    template: 'welcome',
    templateVersion: 1,
    variables: TEMPLATES.welcome.variables,
  };

  it.each([
    ['la misma clave', 'tenant-1', { idempotencyKey: first }, 1],
    [
      'la misma clave en mayúsculas',
      'tenant-1',
      { idempotencyKey: first.toUpperCase() },
      1,
    ],
    [
      'la misma clave con otro contenido',
      'tenant-1',
      { to: 'otra@example.invalid' },
      1,
    ],
    [
      'otra clave (un reintento)',
      'tenant-1',
      { idempotencyKey: randomUUID() },
      2,
    ],
    ['la misma clave en otro tenant', 'tenant-2', {}, 2],
    ['la misma clave sin tenant', null, {}, 2],
  ])('%s', async (_name, tenantId, overrides, expected) => {
    const jobs = new Set<string>();
    const queue = {
      name: EMAIL_QUEUE,
      // Como BullMQ: un `jobId` que ya existe no crea otro job.
      add: (_job: string, _data: unknown, { jobId }: { jobId: string }) =>
        Promise.resolve(jobs.add(jobId)),
      getJob: () => Promise.resolve(undefined),
    } as unknown as Queue;
    const producer = new EmailQueueProducer(queue, {
      ttlMs: 60_000,
      deadLetter: { discard: () => Promise.resolve(false) },
    });
    const enqueue = (tenant: string | null, job: EmailJobRequest) =>
      RequestContext.run({ requestId: 'req-1', tenantId: tenant }, () =>
        producer.enqueue(job),
      );
    await enqueue('tenant-1', request);
    await enqueue(tenantId, { ...request, ...overrides });
    expect(jobs.size).toBe(expected);
  });
});
