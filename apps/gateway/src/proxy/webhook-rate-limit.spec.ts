import {
  FixedWindowLimiter,
  WEBHOOK_RATE_WINDOW_MS,
  clientKey,
} from './webhook-rate-limit';

describe('FixedWindowLimiter', () => {
  let now: number;
  const limiterOf = (limit: number, maxClients?: number) =>
    new FixedWindowLimiter(limit, () => now, maxClients);
  beforeEach(() => {
    now = 1_000;
  });

  it('admite el límite justo y después indica cuánto falta', () => {
    const limiter = limiterOf(2);
    expect([limiter.hit('a'), limiter.hit('a'), limiter.hit('a')]).toEqual([
      0, 0, 60,
    ]);
    now += 59_001;
    expect(limiter.hit('a')).toBe(1);
  });

  it('la ventana dura un minuto desde la primera petición', () => {
    expect(WEBHOOK_RATE_WINDOW_MS).toBe(60_000);
    const limiter = limiterOf(1);
    limiter.hit('a');
    now += 59_999;
    expect(limiter.hit('a')).toBe(1);
    now += 1;
    expect(limiter.hit('a')).toBe(0);
    expect(limiter.hit('a')).toBe(60);
  });

  it('cada cliente tiene su cuenta', () => {
    const limiter = limiterOf(1);
    expect([limiter.hit('a'), limiter.hit('b')]).toEqual([0, 0]);
    expect(limiter.hit('a')).toBeGreaterThan(0);
  });

  it('olvida las ventanas vencidas', () => {
    const limiter = limiterOf(1);
    for (let i = 0; i < 100; i++) limiter.hit(`c${i}`);
    expect(limiter.size).toBe(100);
    now += WEBHOOK_RATE_WINDOW_MS;
    limiter.hit('a');
    expect(limiter.size).toBe(1);
  });

  it('la memoria está acotada: al llenarse olvida la más antigua', () => {
    const limiter = limiterOf(1, 2);
    for (const client of ['a', 'b', 'c']) limiter.hit(client);
    expect(limiter.size).toBe(2);
    expect(limiter.hit('b')).toBeGreaterThan(0);
    expect(limiter.hit('c')).toBeGreaterThan(0);
    expect(limiter.hit('a')).toBe(0);
  });
});

describe('clientKey', () => {
  it.each([
    ['198.51.100.4', '198.51.100.4'],
    ['::ffff:198.51.100.4', '198.51.100.4'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:db8:1:2::9', '2001:db8:1:2'],
    ['2001:0DB8:0001:0002::', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['::1', '0:0:0:0'],
    [undefined, 'unknown'],
  ])('%s -> %s', (ip, expected) => {
    expect(clientKey(ip)).toBe(expected);
  });
});
