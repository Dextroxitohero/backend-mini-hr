import { parseResendEvent } from './resend-events';

const NOW = new Date('2026-12-31T12:00:00.000Z');
const CREATED_AT = '2026-12-31T11:59:58.126Z';
const PRIVATE = 'persona.privada@empresa.example';

const parse = (event: unknown) =>
  parseResendEvent(Buffer.from(JSON.stringify(event)), NOW);
const event = (type: unknown, data: object = {}, rest: object = {}) => ({
  type,
  created_at: CREATED_AT,
  data: { email_id: 'id-proveedor', to: [PRIVATE], subject: PRIVATE, ...data },
  ...rest,
});

describe('parseResendEvent', () => {
  it('email.delivered: entregado a la hora del aviso', () => {
    expect(parse(event('email.delivered'))).toEqual({
      type: 'email.delivered',
      providerMessageId: 'id-proveedor',
      outcome: { kind: 'delivered', at: new Date(CREATED_AT) },
    });
  });

  it('admite la hora con microsegundos y desfase', () => {
    expect(
      parse(
        event(
          'email.delivered',
          {},
          { created_at: '2026-12-31T05:59:58.126719-06:00' },
        ),
      ).outcome,
    ).toEqual({ kind: 'delivered', at: new Date(CREATED_AT) });
  });

  it.each([
    undefined,
    5,
    'ayer',
    '2026-12-31T11:59:58',
    '2026-13-45T11:59:58Z',
  ])('con una hora no válida (%j) usa la de recepción', (created_at) => {
    expect(parse(event('email.delivered', {}, { created_at })).outcome).toEqual(
      { kind: 'delivered', at: NOW },
    );
  });

  it.each<[object | undefined, boolean]>([
    [{ type: 'Transient', subType: 'General' }, true],
    [{ type: 'Transient', subType: 'MailboxFull' }, true],
    [{ type: 'Temporary' }, true],
    [{ type: 'Transient', subType: 'MessageTooLarge' }, false],
    [{ type: 'Transient', subType: 'ContentRejected' }, false],
    [{ type: 'Transient', subType: 'AttachmentRejected' }, false],
    [{ type: 'Permanent', subType: 'General' }, false],
    [{ type: 'Undetermined', subType: 'Undetermined' }, false],
    [{ type: 'Nuevo' }, false],
    [undefined, false],
  ])('email.bounced con %j: reintentable = %s', (bounce, retryable) => {
    expect(parse(event('email.bounced', { bounce })).outcome).toEqual({
      kind: 'failed',
      failureReason: 'bounced',
      retryable,
    });
  });

  it.each([
    ['email.failed', 'rejected'],
    ['email.suppressed', 'suppressed'],
  ])('%s: fallido sin reintento (%s)', (type, failureReason) => {
    expect(parse(event(type)).outcome).toEqual({
      kind: 'failed',
      failureReason,
      retryable: false,
    });
  });

  it.each([
    'email.sent',
    'email.scheduled',
    'email.delivery_delayed',
    'email.complained',
    'email.opened',
    'email.clicked',
    'email.received',
    'contact.topics.updated',
    'email.nuevo',
  ])('%s no cambia ningún estado', (type) => {
    expect(parse(event(type))).toMatchObject({ type, outcome: null });
  });

  it.each([
    undefined,
    7,
    PRIVATE,
    'constructor',
    'email.delivered\n',
    `email.${'a'.repeat(64)}`,
  ])('no devuelve un tipo que no lo parece (%j)', (type) => {
    expect(parse(event(type))).toMatchObject({
      type: 'unknown',
      outcome: null,
    });
  });

  it.each([undefined, 7, '', 'a'.repeat(257), ['id']])(
    'sin un email_id válido (%j) no hay mensaje que buscar',
    (email_id) => {
      expect(
        parse(event('email.delivered', { email_id })).providerMessageId,
      ).toBeNull();
    },
  );

  it.each([
    '',
    'no es json',
    'null',
    '[]',
    '"x"',
    '{"type":"email.delivered"}',
  ])('no lanza con el cuerpo %j', (body) => {
    expect(
      parseResendEvent(Buffer.from(body), NOW).providerMessageId,
    ).toBeNull();
  });

  it('no devuelve direcciones, asunto ni textos del proveedor', () => {
    const parsed = parse(
      event('email.bounced', { bounce: { type: PRIVATE, message: PRIVATE } }),
    );
    expect(JSON.stringify(parsed)).not.toContain(PRIVATE);
  });
});
