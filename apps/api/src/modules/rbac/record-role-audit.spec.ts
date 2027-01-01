import { Logger } from '@nestjs/common';
import { RequestContext } from '@app/common';
import type { NewAuditEvent } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';
import type { DenialReason } from './domain/role-grant.policy';
import { recordRoleAudit } from './record-role-audit';

const CONTEXT: AuthorizationContext = {
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [{ id: 'rol-actor', name: 'Nombre privado', type: 'custom' }],
  permissions: ['roles:read'],
};
const ATTEMPT = {
  action: 'role.update',
  resourceType: 'role',
  resourceId: 'rol-x',
} as const;

describe('recordRoleAudit (BE-12-001-FIX)', () => {
  let warned: jest.SpyInstance;
  let failed: jest.SpyInstance;
  beforeEach(() => {
    warned = jest.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
    failed = jest.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  /** Registra con `context` y devuelve lo que llegó al sink. */
  function record(
    context: unknown,
    reason?: DenialReason,
    requestId = 'req-1',
  ): NewAuditEvent[] {
    const sink = { record: jest.fn().mockResolvedValue(undefined) };
    RequestContext.run({ requestId }, () =>
      recordRoleAudit(sink, context as AuthorizationContext, ATTEMPT, reason),
    );
    return sink.record.mock.calls.map(([event]: [NewAuditEvent]) => event);
  }

  it.each<[string, AuthorizationContext, string, string | null]>([
    ['tenant', CONTEXT, 'user', 'tenant-a'],
    [
      'self',
      { ...CONTEXT, scope: 'self', tenantId: 'tenant-a' },
      'user',
      'tenant-a',
    ],
    [
      'plataforma',
      {
        ...CONTEXT,
        scope: 'platform',
        tenantId: null,
        companyAccess: { kind: 'unrestricted' },
      },
      'platform',
      null,
    ],
  ])(
    'contexto de %s: registra el evento sin avisos',
    (_label, context, type, tenantId) => {
      expect(record(context)).toEqual([
        {
          ...ATTEMPT,
          actor: { type, id: 'usuario-a' },
          tenantId,
          requestId: 'req-1',
          outcome: 'succeeded',
        },
      ]);
      expect(warned).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
    },
  );

  it.each<[string, unknown]>([
    ['ausente', undefined],
    ['tenant vacío', { ...CONTEXT, tenantId: '' }],
    ['tenant null fuera de plataforma', { ...CONTEXT, tenantId: null }],
    ['plataforma con tenant', { ...CONTEXT, scope: 'platform' }],
    ['sin usuario', { ...CONTEXT, userId: '' }],
  ])(
    'contexto inválido (%s): solo un aviso, sin ids del contexto',
    (_label, context) => {
      expect(record(context, 'invalid_input')).toEqual([]);
      expect(record(context)).toEqual([]);
      // Igualdad exacta: ni usuario, ni tenant, ni recurso.
      const entry = { msg: 'audit event rejected', action: 'role.update' };
      expect(warned.mock.calls).toStrictEqual([
        [{ ...entry, reason: 'invalid_input', requestId: 'req-1' }],
        [{ ...entry, requestId: 'req-1' }],
      ]);
      expect(failed).not.toHaveBeenCalled();
    },
  );

  it('el aviso no copia un requestId inválido', () => {
    record(undefined, undefined, 'con espacio\n');
    expect(warned.mock.calls).toEqual([
      [{ msg: 'audit event rejected', action: 'role.update', requestId: null }],
    ]);
  });

  it('con un contexto inválido tampoco lanza si falla el log', () => {
    warned.mockImplementation(() => {
      throw new Error('log caído');
    });
    expect(() => record(undefined)).not.toThrow();
    expect(warned).toHaveBeenCalledTimes(1);
  });
});
