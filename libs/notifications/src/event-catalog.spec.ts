import {
  NOTIFICATION_COMBINATIONS,
  NOTIFICATION_EVENTS,
  isCriticalEvent,
} from './event-catalog';

describe('catálogo de tipos de evento (contracts/API.md §12.1)', () => {
  it('tiene los tipos del contrato, y OTP y recuperación son críticos', () => {
    expect(NOTIFICATION_EVENTS).toEqual({
      otp: { critical: true },
      'password-recovery': { critical: true },
      invitation: { critical: false },
      welcome: { critical: false },
    });
    expect(isCriticalEvent('otp')).toBe(true);
    expect(isCriticalEvent('password-recovery')).toBe(true);
    expect(isCriticalEvent('invitation')).toBe(false);
    expect(isCriticalEvent('welcome')).toBe(false);
  });

  it('da todas las combinaciones de evento y canal, sin repetir', () => {
    expect(NOTIFICATION_COMBINATIONS).toEqual([
      { eventType: 'otp', channel: 'email' },
      { eventType: 'password-recovery', channel: 'email' },
      { eventType: 'invitation', channel: 'email' },
      { eventType: 'welcome', channel: 'email' },
    ]);
  });
});
