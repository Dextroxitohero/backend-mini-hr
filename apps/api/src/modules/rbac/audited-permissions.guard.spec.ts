import type { LoggerService } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AuditSink } from '@app/audit';
import { AUTHORIZATION_CONTEXT_PROVIDER, AccessPolicy } from '@app/authz';
import { AppException } from '@app/common';
import { configureHttpApp } from '../../http-app';
import { RbacModule } from './rbac.module';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const actor = (overrides: object = {}) => ({
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions: ['roles:read'],
  ...overrides,
});
const PLATFORM = actor({
  scope: 'platform',
  tenantId: null,
  permissions: ['platform-roles:read'],
});

type Write = [
  method: string,
  path: string,
  action: string,
  resourceType: string,
  resourceId: string | null,
];
const WRITES: Write[] = [
  ['POST', '/roles', 'role.create', 'role', null],
  ['PATCH', '/roles/r-1', 'role.update', 'role', 'r-1'],
  ['DELETE', '/roles/r-1', 'role.delete', 'role', 'r-1'],
  ['PUT', '/roles/r-1/permissions', 'role.permissions.update', 'role', 'r-1'],
  [
    'POST',
    '/role-assignments',
    'role-assignment.create',
    'role-assignment',
    null,
  ],
  [
    'DELETE',
    '/role-assignments/m-1/r-1',
    'role-assignment.delete',
    'role-assignment',
    'm-1/r-1',
  ],
];

describe('403 del guard auditado (BE-12-002)', () => {
  const getContext = jest.fn<Promise<unknown>, [unknown]>();
  const record = jest.fn<Promise<void>, unknown[]>();
  let app: NestExpressApplication;
  let warned: jest.SpyInstance;
  let failed: jest.SpyInstance;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [RbacModule.forRoot()],
    })
      .overrideProvider(AUTHORIZATION_CONTEXT_PROVIDER)
      .useValue({ getContext })
      .overrideProvider(AuditSink)
      .useValue({ record })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
    await app.listen(0, '127.0.0.1');
  });
  afterAll(() => app.close());
  beforeEach(() => {
    getContext.mockReset().mockResolvedValue(actor());
    record.mockReset().mockResolvedValue(undefined);
    warned = jest.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
    failed = jest.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  async function call(method: string, path: string) {
    const res = await fetch(`${await app.getUrl()}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'req-1',
        // El actor y el tenant nunca salen de aquí.
        'x-user-id': 'usuario-b',
        'x-tenant-id': 'tenant-b',
      },
      ...(method !== 'GET' && {
        body: JSON.stringify({ membershipId: 'm-9', roleId: 'r-9' }),
      }),
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { error } = (await res.json()) as { error?: { code: string } };
    return { status: res.status, code: error?.code };
  }
  const FORBIDDEN = { status: 403, code: 'FORBIDDEN' };

  it.each(WRITES)(
    '%s %s: audita %s sin el permiso, y el contexto se resuelve una sola vez',
    async (method, path, action, resourceType, resourceId) => {
      expect(await call(method, path)).toEqual(FORBIDDEN);
      expect(record.mock.calls).toEqual([
        [
          {
            actor: { type: 'user', id: 'usuario-a' },
            action,
            resourceType,
            resourceId,
            tenantId: 'tenant-a',
            companyId: null,
            requestId: 'req-1',
            outcome: 'denied',
            reason: 'permission_missing',
          },
        ],
      ]);
      expect(getContext).toHaveBeenCalledTimes(1);
    },
  );

  // Con una empresa del actor, otros restringidos a ella verían el evento
  // (12-audit, regla 6): el recurso no se ha leído y no se sabe de quién es.
  it.each(
    WRITES.flatMap((write) =>
      [['empresa-1'], ['empresa-1', 'empresa-2']].map(
        (companyIds) => [...write, companyIds] as const,
      ),
    ),
  )(
    '%s %s: un actor restringido a empresas no pone la suya (%s %s %s %j)',
    async (method, path, action, resourceType, resourceId, companyIds) => {
      getContext.mockResolvedValue(
        actor({ companyAccess: { kind: 'restricted', companyIds } }),
      );
      expect(await call(method, path)).toEqual(FORBIDDEN);
      expect(record.mock.calls).toEqual([
        [
          {
            actor: { type: 'user', id: 'usuario-a' },
            action,
            resourceType,
            resourceId,
            tenantId: 'tenant-a',
            companyId: null,
            requestId: 'req-1',
            outcome: 'denied',
            reason: 'permission_missing',
          },
        ],
      ]);
      expect(warned).not.toHaveBeenCalled();
    },
  );

  it.each(WRITES)(
    '%s %s: desde plataforma, actor platform y tenant null',
    async (method, path, action) => {
      getContext.mockResolvedValue(PLATFORM);
      expect(await call(method, path)).toEqual(FORBIDDEN);
      expect(record.mock.calls).toEqual([
        [
          expect.objectContaining({
            action,
            actor: { type: 'platform', id: 'usuario-a' },
            tenantId: null,
            reason: 'actor_scope_not_allowed',
          }),
        ],
      ]);
    },
  );

  it('un contexto self no gestiona roles, aunque declare el permiso', async () => {
    getContext.mockResolvedValue(
      actor({ scope: 'self', permissions: ['roles:update'] }),
    );
    expect(await call('PATCH', '/roles/r-1')).toEqual(FORBIDDEN);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { type: 'user', id: 'usuario-a' },
        reason: 'actor_scope_not_allowed',
      }),
    );
  });

  it.each([
    ['con un carácter de control', 'a%00b'],
    ['demasiado largo', 'x'.repeat(258)],
  ])('un id %s no se registra', async (_label, id) => {
    expect(await call('DELETE', `/roles/${id}`)).toEqual(FORBIDDEN);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'role.delete', resourceId: null }),
    );
    expect(failed).not.toHaveBeenCalled();
  });

  it('contexto inválido: 403 y un aviso, sin evento ni ids', async () => {
    getContext.mockResolvedValue(
      actor({ companyAccess: { kind: 'restricted', companyIds: [] } }),
    );
    expect(await call('PATCH', '/roles/r-1')).toEqual(FORBIDDEN);
    expect(record).not.toHaveBeenCalled();
    expect(warned.mock.calls).toEqual([
      [
        {
          msg: 'audit event rejected',
          action: 'role.update',
          reason: 'invalid_input',
          requestId: 'req-1',
        },
      ],
    ]);
  });

  it('sin evento: lecturas denegadas, 401 y fallos al resolver el contexto', async () => {
    getContext.mockResolvedValue(actor({ permissions: [] }));
    expect(await call('GET', '/roles')).toEqual(FORBIDDEN);
    expect(await call('GET', '/role-assignments?membershipId=m-1')).toEqual(
      FORBIDDEN,
    );
    getContext.mockResolvedValue(null);
    expect((await call('PATCH', '/roles/r-1')).status).toBe(401);
    getContext.mockRejectedValue(new AppException('SERVICE_UNAVAILABLE'));
    expect((await call('PATCH', '/roles/r-1')).status).toBe(503);
    expect(record).not.toHaveBeenCalled();
    expect(warned).not.toHaveBeenCalled();
  });

  it('un fallo al evaluar el permiso no es una denegación: sin evento', async () => {
    jest.spyOn(app.get(AccessPolicy), 'isGranted').mockImplementation(() => {
      throw new AppException('SERVICE_UNAVAILABLE');
    });
    expect((await call('PATCH', '/roles/r-1')).status).toBe(503);
    expect(record).not.toHaveBeenCalled();
  });

  it('un fallo de la auditoría no abre la ruta ni cambia la respuesta', async () => {
    record.mockImplementation(() => {
      throw new Error('sink caído');
    });
    expect(await call('DELETE', '/roles/r-1')).toEqual(FORBIDDEN);
    expect(record).toHaveBeenCalledTimes(1);
  });
});
