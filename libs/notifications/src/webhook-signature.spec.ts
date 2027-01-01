import { createHmac, randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { WebhookSignatureVerifier } from './webhook-signature';
import type { SignedRequest } from './webhook-signature';

const NOW = new Date('2026-12-31T12:00:00.000Z');
const NOW_SECONDS = NOW.getTime() / 1000;
const EVENT_ID = 'msg_sintetico';
const key = randomBytes(24);
const secretOf = (bytes: Buffer) => `whsec_${bytes.toString('base64')}`;
const body = Buffer.from('{"type":"email.delivered","texto":"ñ"}');

function sign(
  id: string,
  timestamp: string,
  content: Buffer = body,
  signingKey = key,
): string {
  const mac = createHmac('sha256', signingKey);
  mac.update(Buffer.concat([Buffer.from(`${id}.${timestamp}.`), content]));
  return `v1,${mac.digest('base64')}`;
}

const signed = (overrides: Partial<SignedRequest> = {}): SignedRequest => {
  const { id = EVENT_ID, timestamp = String(NOW_SECONDS) } = overrides;
  return { id, timestamp, signature: sign(id, timestamp), body, ...overrides };
};

describe('WebhookSignatureVerifier', () => {
  const verifier = new WebhookSignatureVerifier(secretOf(key));
  const verify = (request: SignedRequest) =>
    verifier.verify(request, NOW).result;

  it('acepta una firma válida y devuelve el id del aviso', () => {
    expect(verifier.verify(signed(), NOW)).toEqual({
      result: 'valid',
      eventId: EVENT_ID,
    });
  });

  it('usa la hora actual por defecto', () => {
    const now = String(Math.floor(Date.now() / 1000));
    expect(verifier.verify(signed({ timestamp: now })).result).toBe('valid');
    expect(verifier.verify(signed({ timestamp: '1' })).result).toBe('expired');
  });

  it.each<[string, Partial<SignedRequest>]>([
    ['otro cuerpo', { body: Buffer.from('{"type":"email.bounced"}') }],
    ['un byte más', { body: Buffer.concat([body, Buffer.from('\n')]) }],
    ['el cuerpo vacío', { body: Buffer.alloc(0) }],
    [
      'otro secreto',
      {
        signature: sign(EVENT_ID, String(NOW_SECONDS), body, randomBytes(24)),
      },
    ],
    [
      'la firma de otro aviso',
      { signature: sign('msg_otro', String(NOW_SECONDS)) },
    ],
    [
      'la firma de otra hora',
      { signature: sign(EVENT_ID, String(NOW_SECONDS - 1)) },
    ],
    ['una firma truncada', { signature: signed().signature!.slice(0, -1) }],
    ['una firma alargada', { signature: `${signed().signature}=` }],
    ['otra versión', { signature: signed().signature!.replace('v1', 'v2') }],
    ['sin versión', { signature: signed().signature!.slice(3) }],
    ['una firma que no es base64', { signature: 'v1,ñ' }],
    ['una firma vacía', { signature: 'v1,' }],
  ])('rechaza %s', (_label, overrides) => {
    expect(verify(signed(overrides))).toBe('mismatch');
  });

  it('acepta varias firmas si una coincide, en cualquier posición', () => {
    const good = signed().signature!;
    const other = sign(EVENT_ID, String(NOW_SECONDS), body, randomBytes(24));
    for (const signature of [
      `${other} ${good}`,
      `${good} ${other}`,
      `v1a,abc v2,abc ${other} ${good}`,
    ]) {
      expect(verify(signed({ signature }))).toBe('valid');
    }
    expect(verify(signed({ signature: `${other} ${other}` }))).toBe('mismatch');
  });

  it.each([
    [-300, 'valid'],
    [-301, 'expired'],
    [300, 'valid'],
    [301, 'expired'],
  ])('con una firma de hace o dentro de %i s: %s', (offset, expected) => {
    const timestamp = String(NOW_SECONDS + offset);
    expect(verify(signed({ timestamp }))).toBe(expected);
  });

  it.each<[string, Partial<SignedRequest>]>([
    ['sin id', { id: undefined }],
    ['sin hora', { timestamp: undefined }],
    ['sin firma', { signature: undefined }],
    ['con la firma vacía', { signature: '' }],
    ['con una hora que no es un entero', { timestamp: `${NOW_SECONDS}.0` }],
    ['con una hora hexadecimal', { timestamp: '0x10' }],
    ['con un id demasiado largo', { id: 'a'.repeat(129) }],
  ])('rechaza una petición %s aunque firme lo que envía', (_l, overrides) => {
    const request = signed(overrides);
    expect(verify({ ...request, ...overrides })).toBe('missing');
  });

  it('un punto en el id no permite repartir de otra forma lo firmado', () => {
    // `a.1.cuerpo` firmado se podría presentar como id `a.1`.
    const content = Buffer.from(`${NOW_SECONDS}.resto`);
    const signature = sign('msg_a', '1', content);
    expect(
      verify({
        id: 'msg_a.1',
        timestamp: String(NOW_SECONDS),
        signature,
        body: Buffer.from('resto'),
      }),
    ).toBe('missing');
  });

  it('no muestra la clave al inspeccionarlo ni al serializarlo', () => {
    const shown = `${inspect(verifier, { depth: 9, showHidden: true })}${JSON.stringify(verifier)}`;
    expect(shown).not.toContain(key.toString('base64'));
    expect(shown).not.toContain(key.toString('hex'));
    expect(Object.keys(verifier)).toEqual([]);
  });
});
