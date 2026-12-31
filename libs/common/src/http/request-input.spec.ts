import {
  MAX_UNKNOWN_FIELD_ISSUES,
  hasControlCharacter,
  readBody,
  rejectUnknownFields,
} from './request-input';
import type { Issues } from './request-input';

const many = (count: number, prefix = 'x') =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`${prefix}${i}`, 1]),
  );

describe('readBody', () => {
  it('devuelve el cuerpo y añade un issue por campo no admitido', () => {
    const issues: Issues = [];
    const body = { name: 'a', tenantId: 't', userId: 'u' };
    expect(readBody(body, ['name'], issues)).toBe(body);
    expect(issues).toEqual([
      { field: 'tenantId', issue: 'unknown_field' },
      { field: 'userId', issue: 'unknown_field' },
    ]);
  });

  it.each([undefined, null, 'x', 1, [], [{}]])(
    'rechaza un cuerpo que no es un objeto: %j',
    (body) => {
      expect(() => readBody(body, [], [])).toThrow(
        expect.objectContaining({
          code: 'VALIDATION_FAILED',
          details: [{ field: 'body', issue: 'invalid_type' }],
        }) as Error,
      );
    },
  );

  it('solo detalla los 20 primeros campos no admitidos', () => {
    // Literal: es el límite que documenta el contrato.
    expect(MAX_UNKNOWN_FIELD_ISSUES).toBe(20);
    const issues: Issues = [];
    readBody(many(9_000), [], issues);
    expect(issues).toHaveLength(20);
    expect(issues.at(0)).toEqual({ field: 'x0', issue: 'unknown_field' });
    expect(issues.at(-1)).toEqual({ field: 'x19', issue: 'unknown_field' });
  });
});

describe('rejectUnknownFields', () => {
  it('el límite es de toda la petición y no cuenta otros errores', () => {
    const issues: Issues = [{ field: 'name', issue: 'blank' }];
    readBody(many(15), [], issues);
    const ofItem = (property: string) => ({ field: 'items', property });
    rejectUnknownFields(many(15, 'y'), ['y0'], issues, ofItem);
    rejectUnknownFields(many(15, 'z'), [], issues, ofItem);
    expect(issues).toHaveLength(21);
    expect(issues.slice(16)).toEqual(
      ['y1', 'y2', 'y3', 'y4', 'y5'].map((property) => ({
        field: 'items',
        property,
        issue: 'unknown_field',
      })),
    );
  });
});

describe('hasControlCharacter', () => {
  it.each(['\u0000', 'a\n', '\u001fb', '\u007f'])('%j: sí', (text) => {
    expect(hasControlCharacter(text)).toBe(true);
  });
  it.each(['', 'a b', 'ñ\u0080'])('%j: no', (text) => {
    expect(hasControlCharacter(text)).toBe(false);
  });
});
