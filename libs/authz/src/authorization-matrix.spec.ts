import { Controller, Get, Param } from '@nestjs/common';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HttpErrorFilter } from '@app/common';
import {
  AccessPolicy,
  AuthorizationIdentityProvider,
  AuthzModule,
  CurrentAuthorization,
  PermissionsGuard,
  RequirePermissions,
  RoleAssignmentReadRepository,
  RoleReadRepository,
} from './index';
import type {
  AccessResource,
  AuthorizationContext,
  AuthorizationIdentity,
  RoleRecord,
} from './index';

/*
 * Matriz de extremo a extremo (BE-05-010): sesión, roles, guard y AccessPolicy,
 * con la respuesta HTTP. Cada pieza por separado se prueba en su propio spec.
 */

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };
const RESOURCES: Readonly<Record<string, AccessResource>> = {
  general: A,
  'de-e1': { ...A, companyId: 'e-1' },
  'de-e9': { ...A, companyId: 'e-9' },
  'b-general': B,
  'b-de-e1': { ...B, companyId: 'e-1' },
  mio: { ...A, ownerUserId: 'usuario-a' },
  'mio-de-e9': { ...A, ownerUserId: 'usuario-a', companyId: 'e-9' },
  'b-mio': { ...B, ownerUserId: 'usuario-a' },
  'de-otro': { ...A, ownerUserId: 'usuario-b' },
  plataforma: { tenantId: null },
};

@Controller()
class DocumentsController {
  constructor(private readonly policy: AccessPolicy) {}

  @Get('company/:id')
  @RequirePermissions('documents:read')
  company(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('id') id: string,
  ) {
    return this.read(context, 'documents:read', id);
  }

  @Get('own/:id')
  @RequirePermissions('own-documents:read')
  own(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('id') id: string,
  ) {
    return this.read(context, 'own-documents:read', id);
  }

  @Get('platform/:id')
  @RequirePermissions('platform-roles:read')
  platform(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('id') id: string,
  ) {
    return this.read(context, 'platform-roles:read', id);
  }

  /** Como un caso de uso cuyo repositorio no filtra nada. */
  private read(context: AuthorizationContext, permission: string, id: string) {
    this.policy.assertCanAccess(context, permission, RESOURCES[id]);
    return { id, userId: context.userId };
  }
}

interface Actor {
  /** `null`: sin sesión. */
  readonly identity: AuthorizationIdentity | null;
  readonly roles: readonly RoleRecord[];
}

const role = (
  permissionKeys: string[],
  overrides: Partial<RoleRecord> = {},
): RoleRecord => ({
  id: 'rol-1',
  scope: 'tenant',
  tenantId: 'tenant-a',
  name: 'Rol',
  type: 'custom',
  active: true,
  permissionKeys,
  ...overrides,
});
const BOTH = ['documents:read', 'own-documents:read'];
const READER = role(BOTH);
const PLATFORM_ROLE = role(['platform-roles:read'], {
  scope: 'platform',
  tenantId: null,
});

/** Actor del tenant A; sin `companyIds`, sin restricción de empresa. */
const member = (
  scope: 'tenant' | 'self',
  roles: RoleRecord[] = [READER],
  companyIds?: string[],
): Actor => ({
  identity: {
    userId: 'usuario-a',
    membershipId: 'membresia-a',
    scope,
    tenantId: 'tenant-a',
    companyAccess: companyIds
      ? { kind: 'restricted', companyIds }
      : { kind: 'unrestricted' },
  },
  roles,
});
const tenant = (...roles: RoleRecord[]) => member('tenant', roles);
const TENANT = tenant(READER);
const SELF = member('self');
const inCompany = (...companyIds: string[]) =>
  member('tenant', [READER], companyIds);
const platform = (...roles: RoleRecord[]): Actor => ({
  identity: {
    userId: 'usuario-a',
    membershipId: 'membresia-a',
    scope: 'platform',
    tenantId: null,
    companyAccess: { kind: 'unrestricted' },
  },
  roles,
});
/** Roles de `membresia-b`, otra membresía que puede entrar en todas las rutas. */
const OTHER_MEMBERSHIP_ROLES = [
  role(BOTH, { id: 'rol-de-b' }),
  { ...PLATFORM_ROLE, id: 'rol-de-b-plataforma' },
];
const NO_SESSION: Actor = { identity: null, roles: [READER, PLATFORM_ROLE] };

/** Lo que daría acceso a lo ajeno, y lo quitaría a lo propio, si se leyera. */
const FORGED_HEADERS = {
  authorization: 'Bearer valor-sintetico',
  cookie: 'session=valor-sintetico',
  'x-user-id': 'usuario-b',
  'x-membership-id': 'membresia-b',
  'x-tenant-id': 'tenant-b',
  'x-company-id': 'e-9',
  'x-scope': 'platform',
  'x-permissions': [...BOTH, 'platform-roles:read'].join(),
};

const MATRIX: [group: string, rows: [string, Actor, string, number][]][] = [
  [
    'sin contexto',
    [
      ['permiso de empresa', NO_SESSION, 'company/general', 401],
      ['permiso self', NO_SESSION, 'own/mio', 401],
      ['permiso de plataforma', NO_SESSION, 'platform/plataforma', 401],
      ['recurso inexistente', NO_SESSION, 'company/no-existe', 401],
    ],
  ],
  [
    'tenant',
    [
      ['propio', TENANT, 'company/general', 200],
      ['ajeno', TENANT, 'company/b-general', 404],
      ['inexistente', TENANT, 'company/no-existe', 404],
      ['recurso de plataforma', TENANT, 'company/plataforma', 404],
      ['rol de otro tenant', tenant(role(BOTH, B)), 'company/general', 403],
    ],
  ],
  [
    // `x-membership-id` nombra a otra membresía que sí tiene el permiso.
    'membresía sin el permiso',
    [
      ['tenant', tenant(role(['roles:read'])), 'company/general', 403],
      [
        'tenant, inexistente',
        tenant(role(['roles:read'])),
        'company/no-existe',
        403,
      ],
      [
        'empresa',
        member('tenant', [role(['own-documents:read'])], ['e-1']),
        'company/de-e1',
        403,
      ],
      ['self', member('self', [role(['documents:read'])]), 'own/mio', 403],
      ['plataforma', platform(), 'platform/plataforma', 403],
    ],
  ],
  [
    'plataforma',
    [
      ['propio', platform(PLATFORM_ROLE), 'platform/plataforma', 200],
      ['recurso de tenant', platform(PLATFORM_ROLE), 'platform/general', 404],
      ['ruta de tenant', platform(PLATFORM_ROLE), 'company/general', 403],
      ['ruta self', platform(PLATFORM_ROLE), 'own/mio', 403],
      [
        'permisos de tenant en un rol de plataforma',
        platform({ ...PLATFORM_ROLE, permissionKeys: BOTH }),
        'company/general',
        403,
      ],
      ['rol de tenant', platform(READER), 'company/general', 403],
      ['ruta de plataforma', TENANT, 'platform/plataforma', 403],
      [
        'rol de plataforma en tenant',
        tenant(PLATFORM_ROLE),
        'platform/plataforma',
        403,
      ],
      [
        'permiso de plataforma en un rol de tenant',
        tenant(role(['platform-roles:read'])),
        'platform/plataforma',
        403,
      ],
    ],
  ],
  [
    'empresa',
    [
      ['sin restricción', TENANT, 'company/de-e9', 200],
      ['propia', inCompany('e-1'), 'company/de-e1', 200],
      ['una de varias', inCompany('e-1', 'e-9'), 'company/de-e9', 200],
      ['ajena', inCompany('e-1'), 'company/de-e9', 404],
      ['recurso sin empresa', inCompany('e-1'), 'company/general', 404],
      ['propia, de otro tenant', inCompany('e-1'), 'company/b-de-e1', 404],
      ['restringida vacía', inCompany(), 'company/de-e1', 403],
      ['restringida vacía, inexistente', inCompany(), 'company/no-existe', 403],
      ['restringida vacía, self', member('self', [READER], []), 'own/mio', 403],
    ],
  ],
  [
    'self',
    [
      ['propio', SELF, 'own/mio', 200],
      ['ajeno', SELF, 'own/de-otro', 404],
      ['sin dueño', SELF, 'own/general', 404],
      ['propio, de otro tenant', SELF, 'own/b-mio', 404],
      [
        'propio, de empresa ajena',
        member('self', [READER], ['e-1']),
        'own/mio-de-e9',
        404,
      ],
      ['ruta de empresa', SELF, 'company/mio', 403],
      ['propio, desde tenant', TENANT, 'own/mio', 200],
      ['ajeno, desde tenant', TENANT, 'own/de-otro', 404],
    ],
  ],
  [
    'rol inactivo',
    [
      ['solo', tenant({ ...READER, active: false }), 'company/general', 403],
      [
        'solo, en self',
        member('self', [{ ...READER, active: false }]),
        'own/mio',
        403,
      ],
      [
        'solo, en plataforma',
        platform({ ...PLATFORM_ROLE, active: false }),
        'platform/plataforma',
        403,
      ],
      [
        'junto a uno activo con otro permiso',
        tenant(
          { ...READER, active: false },
          role(['roles:read'], { id: 'rol-2' }),
        ),
        'company/general',
        403,
      ],
      [
        'junto a uno activo con el permiso',
        tenant({ ...READER, active: false }, role(BOTH, { id: 'rol-2' })),
        'company/general',
        200,
      ],
    ],
  ],
  [
    'permiso inexistente',
    [
      ['sin roles', tenant(), 'company/general', 403],
      ['comodín', tenant(role(['documents:*', '*'])), 'company/general', 403],
      [
        'acción desconocida',
        tenant(role(['documents:manage'])),
        'company/general',
        403,
      ],
      [
        'recurso inexistente',
        tenant(role(['documents:*'])),
        'company/no-existe',
        403,
      ],
      [
        'junto a uno válido',
        tenant(role(['documents:*', 'documents:read'])),
        'company/general',
        200,
      ],
    ],
  ],
];

const CODES: Readonly<Record<number, string>> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
};

describe('matriz de autorización: guard y AccessPolicy (BE-05-010)', () => {
  let app: INestApplication;
  let base: string;
  let actor: Actor;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthzModule.forRoot({
          permissions: [
            [
              { key: 'documents:read', scope: 'company', description: 'S' },
              { key: 'own-documents:read', scope: 'self', description: 'S' },
            ],
          ],
        }),
      ],
      controllers: [DocumentsController],
      providers: [{ provide: APP_GUARD, useClass: PermissionsGuard }],
    })
      .overrideProvider(AuthorizationIdentityProvider)
      .useValue({ getIdentity: () => Promise.resolve(actor.identity) })
      // Este puerto no filtra: decide el resolutor.
      .overrideProvider(RoleReadRepository)
      .useValue({
        findByIds: () =>
          Promise.resolve([...actor.roles, ...OTHER_MEMBERSHIP_ROLES]),
      })
      .overrideProvider(RoleAssignmentReadRepository)
      .useValue({
        // Los roles del actor son solo de la membresía de su sesión.
        findByMembership: (tenantId: string | null, membershipId: string) => {
          const roles =
            membershipId === actor.identity?.membershipId
              ? actor.roles
              : membershipId === FORGED_HEADERS['x-membership-id']
                ? OTHER_MEMBERSHIP_ROLES
                : [];
          return Promise.resolve(
            roles.map(({ id }) => ({ membershipId, roleId: id, tenantId })),
          );
        },
      })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new HttpErrorFilter(silentLogger));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(() => app.close());

  describe.each(MATRIX)('%s', (_group, rows) => {
    // Las cabeceras del cliente no cambian el resultado de ninguna fila.
    describe.each<[string, Record<string, string>]>([
      ['sin cabeceras', {}],
      ['con cabeceras falsificadas', FORGED_HEADERS],
    ])('%s', (_headers, headers) => {
      it.each(rows)('%s', async (_label, by, path, status) => {
        actor = by;
        const res = await fetch(`${base}/${path}`, { headers });
        const body = (await res.json()) as { error?: { code: string } };
        expect([res.status, body.error?.code]).toEqual([status, CODES[status]]);
        if (status === 200) {
          const id = path.split('/')[1];
          expect(body).toEqual({ id, userId: 'usuario-a' });
        }
      });
    });
  });
});
