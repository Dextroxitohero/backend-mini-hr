import type { LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AuthorizationIdentityProvider,
  RoleAssignmentReadRepository,
  RoleReadRepository,
} from '@app/authz';
import type { AuthorizationIdentity, RoleRecord } from '@app/authz';
import { HttpErrorFilter } from '@app/common';
import { RbacModule } from './rbac.module';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const IDENTITY: AuthorizationIdentity = {
  userId: 'usuario-a',
  membershipId: 'membresia-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyIds: [],
};

const role = (overrides: Partial<RoleRecord> = {}): RoleRecord => ({
  id: 'rol-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  active: true,
  permissionKeys: ['permissions:read'],
  ...overrides,
});

/** `GET /permissions` con sesión; sin `record`, con los puertos de runtime. */
async function getPermissions(record?: RoleRecord) {
  const builder = Test.createTestingModule({ imports: [RbacModule.forRoot()] })
    .overrideProvider(AuthorizationIdentityProvider)
    .useValue({ getIdentity: () => Promise.resolve(IDENTITY) });
  if (record) {
    // Devuelven el rol sin filtrar: decide el resolutor.
    builder
      .overrideProvider(RoleReadRepository)
      .useValue({ findByIds: () => Promise.resolve([record]) })
      .overrideProvider(RoleAssignmentReadRepository)
      .useValue({
        findByMembership: () =>
          Promise.resolve([
            {
              membershipId: 'membresia-a',
              roleId: 'rol-a',
              tenantId: 'tenant-a',
            },
          ]),
      });
  }
  const app = (await builder.compile()).createNestApplication({
    logger: false,
  });
  app.useGlobalFilters(new HttpErrorFilter(silentLogger));
  try {
    await app.listen(0, '127.0.0.1');
    const res = await fetch(`${await app.getUrl()}/permissions`);
    const body = (await res.json()) as { error?: { code: string } };
    return [res.status, body.error?.code, res.headers.get('cache-control')];
  } finally {
    await app.close();
  }
}

describe('GET /permissions con permisos calculados de los roles (BE-05-004)', () => {
  it('200 si un rol activo de la membresía da el permiso', async () => {
    expect(await getPermissions(role())).toEqual([200, undefined, 'no-store']);
  });

  it.each<[string, Partial<RoleRecord>]>([
    ['inactivo', { active: false }],
    ['de otro tenant', { tenantId: 'tenant-b' }],
    ['de plataforma', { scope: 'platform', tenantId: null }],
    ['sin el permiso', { permissionKeys: ['roles:read'] }],
  ])('403 con un rol %s', async (_label, overrides) => {
    expect(await getPermissions(role(overrides))).toEqual([
      403,
      'FORBIDDEN',
      'no-store',
    ]);
  });

  it('503 con sesión y sin adaptador de persistencia', async () => {
    expect(await getPermissions()).toEqual([
      503,
      'SERVICE_UNAVAILABLE',
      'no-store',
    ]);
  });
});
