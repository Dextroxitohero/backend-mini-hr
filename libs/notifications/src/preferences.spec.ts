import { NOTIFICATION_EVENT_TYPES } from './event-catalog';
import type { NotificationEventType } from './event-catalog';
import { NotificationDeliveryPolicy, resolvePreferences } from './preferences';
import type { NotificationPreferenceRecord } from './preferences';

const record = (
  eventType: NotificationEventType,
  allowed: boolean,
  overrides: Partial<NotificationPreferenceRecord> = {},
): NotificationPreferenceRecord => ({
  tenantId: 'tenant-a',
  userId: 'usuario-a',
  eventType,
  channel: 'email',
  allowed,
  ...overrides,
});

const FOREIGN: [string, Partial<NotificationPreferenceRecord>][] = [
  ['otro usuario', { userId: 'usuario-b' }],
  ['otro tenant', { tenantId: 'tenant-b' }],
];

const allowedBy = (records: NotificationPreferenceRecord[]) =>
  Object.fromEntries(
    resolvePreferences('tenant-a', 'usuario-a', records).map((p) => [
      p.eventType,
      p.allowed,
    ]),
  );

describe('resolvePreferences', () => {
  it('permite todo sin registros', () => {
    expect(allowedBy([])).toEqual({
      otp: true,
      'password-recovery': true,
      invitation: true,
      welcome: true,
    });
  });

  it('aplica lo guardado, salvo en los críticos', () => {
    expect(
      allowedBy(NOTIFICATION_EVENT_TYPES.map((type) => record(type, false))),
    ).toEqual({
      otp: true,
      'password-recovery': true,
      invitation: false,
      welcome: false,
    });
  });

  it('ignora un registro de otro canal o de un tipo retirado', () => {
    const retired = {
      ...record('welcome', false),
      eventType: 'retirado',
    } as unknown as NotificationPreferenceRecord;
    const otherChannel = {
      ...record('welcome', false),
      channel: 'sms',
    } as unknown as NotificationPreferenceRecord;
    expect(allowedBy([retired, otherChannel])).toMatchObject({ welcome: true });
  });

  it.each(FOREIGN)('NOT_FOUND con un registro de %s', (_label, overrides) => {
    expect(() =>
      allowedBy([
        record('invitation', true),
        record('welcome', false, overrides),
      ]),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }) as Error);
  });
});

describe('NotificationDeliveryPolicy.isDeliveryAllowed', () => {
  const policyWith = (
    findByUser: jest.Mock<Promise<NotificationPreferenceRecord[]>>,
  ) =>
    new NotificationDeliveryPolicy({
      findByUser,
      save: () => Promise.reject(new Error('no debe guardar')),
    });
  const returning = (...records: NotificationPreferenceRecord[]) =>
    jest.fn(() => Promise.resolve(records));

  it.each(['otp', 'password-recovery'] as const)(
    '%s se permite siempre, sin leer las preferencias',
    async (type) => {
      const find = jest.fn(() => Promise.reject(new Error('sin persistencia')));
      await expect(
        policyWith(find).isDeliveryAllowed(
          'tenant-a',
          'usuario-a',
          type,
          'email',
        ),
      ).resolves.toBe(true);
      expect(find).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['desactivado', [record('welcome', false)], false],
    ['activado', [record('welcome', true)], true],
    ['sin registro', [], true],
    ['desactivado solo otro tipo', [record('invitation', false)], true],
  ])('un no crítico %s', async (_label, records, expected) => {
    const find = returning(...records);
    await expect(
      policyWith(find).isDeliveryAllowed(
        'tenant-a',
        'usuario-a',
        'welcome',
        'email',
      ),
    ).resolves.toBe(expected);
    expect(find).toHaveBeenCalledWith('tenant-a', 'usuario-a');
  });

  it('decide con el canal que se pide, no con el de otro (L-3)', async () => {
    const policy = policyWith(returning(record('welcome', true)));
    // Aún no hay otro en el catálogo: un canal que no está no se permite.
    const other = 'sms' as unknown as 'email';
    const ask = (channel: 'email') =>
      policy.isDeliveryAllowed('tenant-a', 'usuario-a', 'welcome', channel);
    await expect(ask('email')).resolves.toBe(true);
    await expect(ask(other)).resolves.toBe(false);
  });

  it('no autoriza un no crítico si no se pueden leer las preferencias', async () => {
    const find = jest.fn(() => Promise.reject(new Error('sin persistencia')));
    await expect(
      policyWith(find).isDeliveryAllowed(
        'tenant-a',
        'usuario-a',
        'welcome',
        'email',
      ),
    ).rejects.toThrow('sin persistencia');
  });

  it.each(FOREIGN)('no decide con un registro de %s', async (_l, overrides) => {
    await expect(
      policyWith(
        returning(record('welcome', true, overrides)),
      ).isDeliveryAllowed('tenant-a', 'usuario-a', 'welcome', 'email'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
