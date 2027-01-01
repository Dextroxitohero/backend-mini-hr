import { setImmediate as nextTurn } from 'node:timers/promises';
import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OperationObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { AUTHORIZATION_CONTEXT_PROVIDER } from '@app/authz';
import type { AuthorizationContext, CompanyAccess } from '@app/authz';
import { ERROR_CATALOG } from '@app/common';
import { configureHttpApp } from '../../../http-app';
import { buildOpenApiDocument } from '../../../openapi';
import type { ExcludedAssignment } from '../active-administrator.repository';
import { AuditSink } from '@app/audit';
import { isAdministratorRole } from '../domain/administrator-role';
import { RBAC_ERRORS } from '../domain/rbac-errors';
import type { TargetMembership } from '../domain/role-grant.policy';
import { RbacModule } from '../rbac.module';
import { RoleGrantTransactions } from '../role-grant.transactions';
import type {
  GrantRole,
  RoleGrantTransaction,
} from '../role-grant.transactions';
import {
  MembershipRepository,
  RoleAssignmentRepository,
} from './role-assignment.repository';
import type { RoleAssignment } from './role-assignment.repository';
import { UnavailableRoleGrantStore } from './unavailable-role-grant-store';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const NOW = new Date('2026-06-01T12:30:00.000Z');

const role = (id: string, overrides: Partial<GrantRole> = {}): GrantRole => ({
  id,
  scope: 'tenant',
  tenantId: 'tenant-a',
  name: `Rol ${id}`,
  description: null,
  type: 'custom',
  active: true,
  permissionKeys: ['roles:read'],
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  ...overrides,
});
const adminRole = (id: string, overrides: Partial<GrantRole> = {}) =>
  role(id, {
    type: 'system',
    permissionKeys: [
      'roles:update',
      'role-assignments:create',
      'role-assignments:delete',
    ],
    ...overrides,
  });
const PLATFORM_ROLE = role('p', {
  scope: 'platform',
  tenantId: null,
  type: 'system',
});

const UNRESTRICTED: CompanyAccess = { kind: 'unrestricted' };
const only = (...companyIds: string[]): CompanyAccess => ({
  kind: 'restricted',
  companyIds,
});
const membership = (
  membershipId: string,
  overrides: Partial<TargetMembership> = {},
): TargetMembership => ({
  membershipId,
  userId: `usuario-de-${membershipId}`,
  tenantId: 'tenant-a',
  companyAccess: UNRESTRICTED,
  ...overrides,
});
const assignment = (
  membershipId: string,
  roleId: string,
  tenantId = 'tenant-a',
): RoleAssignment => ({
  tenantId,
  membershipId,
  roleId,
  assignedAt: CREATED_AT,
  assignedBy: 'usuario-x',
});

/** Qué bloquea una transacción hasta terminar. Solo `tenant` cumple el puerto. */
type Locking = 'tenant' | 'role' | 'none';

/** Como en el puerto: `work` se repite, con límite, solo ante un conflicto. */
const MAX_ATTEMPTS = 3;
const SERIALIZATION_FAILURE = '40001';
const serializationFailure = () =>
  Object.assign(new Error('could not serialize access'), {
    code: SERIALIZATION_FAILURE,
  });

/**
 * Adaptador en memoria de los tres puertos. Solo existe en este archivo: en
 * runtime responde `UnavailableRoleGrantStore`.
 *
 * Cada lectura o escritura cede el turno antes, así que dos transacciones
 * simultáneas se intercalan operación a operación si nada las bloquea. Solo
 * deshace las escrituras si falla al confirmar: si un caso de uso escribiera antes
 * de denegar, se vería.
 */
class InMemoryGrants
  implements
    RoleGrantTransactions,
    MembershipRepository,
    RoleAssignmentRepository
{
  roles: GrantRole[] = [];
  members: TargetMembership[] = [];
  assigned: RoleAssignment[] = [];
  /** Tenant que recibió cada llamada. */
  tenants: string[] = [];
  /** Simula un adaptador que olvida filtrar por tenant. */
  leaky = false;
  locking: Locking = 'tenant';
  /** Transacciones que han llegado, y lo que esperan para empezar. */
  arrived = 0;
  start: Promise<void> = Promise.resolve();
  /** Recuentos de administradores hechos. */
  counts = 0;
  /** Lo que hizo cada intento de transacción, en orden. */
  attempts: string[][] = [];
  /** Escrituras que aún fallarán con un conflicto de serialización. */
  conflicts = 0;
  /** Lo mismo al confirmar, cuando `work` ya ha terminado bien. */
  commitConflicts = 0;
  /** Transacciones confirmadas. */
  commits = 0;
  /** Permisos del rol y alcance de la membresía al guardar cada asignación. */
  granted: { keys?: readonly string[]; access?: CompanyAccess }[] = [];
  private readonly locks = new Map<string, Promise<void>>();

  reset(): void {
    this.roles = [];
    this.members = [];
    this.assigned = [];
    this.tenants = [];
    this.leaky = false;
    this.locking = 'tenant';
    this.arrived = 0;
    this.start = Promise.resolve();
    this.counts = 0;
    this.attempts = [];
    this.conflicts = 0;
    this.commitConflicts = 0;
    this.commits = 0;
    this.granted = [];
    this.locks.clear();
  }

  async run<T>(
    tenantId: string,
    work: (tx: RoleGrantTransaction) => Promise<T>,
  ): Promise<T> {
    this.tenants.push(tenantId);
    const releases: (() => void)[] = [];
    const lock = async (kind: Locking, key: string) => {
      if (kind === this.locking) releases.push(await this.lock(key));
    };
    // Cola por orden de llegada, también si aún se espera a las demás.
    const turn = lock('tenant', tenantId);
    this.arrived += 1;
    try {
      await this.start;
      await turn;
      for (let attempt = 1; ; attempt += 1) {
        const { roles, assigned, granted } = this;
        const before = {
          roles: [...roles],
          assigned: [...assigned],
          granted: [...granted],
        };
        try {
          const result = await work(this.transaction(lock));
          await this.commit(before);
          return result;
        } catch (error) {
          const { code } = error as { code?: string };
          if (code !== SERIALIZATION_FAILURE || attempt === MAX_ATTEMPTS) {
            throw error;
          }
        }
      }
    } finally {
      for (const release of releases) release();
    }
  }

  /** Si hay conflicto, deja los datos como estaban `before` de la transacción. */
  private async commit(
    before: Pick<InMemoryGrants, 'roles' | 'assigned' | 'granted'>,
  ): Promise<void> {
    await nextTurn();
    if (this.commitConflicts > 0) {
      this.commitConflicts -= 1;
      Object.assign(this, before);
      throw serializationFailure();
    }
    this.commits += 1;
  }

  async findById(tenantId: string, membershipId: string) {
    const found = await this.in(tenantId, () => this.members);
    return found.find((m) => m.membershipId === membershipId) ?? null;
  }

  async listByMembership(tenantId: string, membershipId: string) {
    const found = await this.in(tenantId, () => this.assigned);
    return found.filter((a) => a.membershipId === membershipId);
  }

  private transaction(
    lock: (kind: Locking, key: string) => Promise<void>,
  ): RoleGrantTransaction {
    const is = (membershipId: string, roleId: string) => (a: RoleAssignment) =>
      a.membershipId === membershipId && a.roleId === roleId;
    const steps: string[] = [];
    this.attempts.push(steps);
    /** El conflicto surge dentro de `work`, como en PostgreSQL. */
    const write = (step: string) => {
      steps.push(step);
      if (this.conflicts === 0) return;
      this.conflicts -= 1;
      throw serializationFailure();
    };
    return {
      roles: {
        findById: async (tenantId, roleId) => {
          steps.push('role');
          await lock('role', roleId);
          const found = await this.in(tenantId, () => this.roles);
          return found.find(({ id }) => id === roleId) ?? null;
        },
        replacePermissions: async (tenantId, roleId, permissionKeys) => {
          write('replacePermissions');
          const found = await this.in(tenantId, () => this.roles);
          const current = found.find(({ id }) => id === roleId);
          if (!current) throw new Error('El rol no está bloqueado');
          const updated = { ...current, permissionKeys, updatedAt: NOW };
          this.roles = this.roles.map((r) => (r === current ? updated : r));
          return updated;
        },
      },
      memberships: {
        findById: (tenantId, membershipId) => {
          steps.push('membership');
          return this.findById(tenantId, membershipId);
        },
      },
      assignments: {
        find: async (tenantId, membershipId, roleId) => {
          steps.push('assignment');
          const found = await this.in(tenantId, () => this.assigned);
          return found.find(is(membershipId, roleId)) ?? null;
        },
        create: async (tenantId, data) => {
          write('create');
          await this.in(tenantId, () => []);
          this.granted.push({
            keys: this.roles.find(({ id }) => id === data.roleId)
              ?.permissionKeys,
            access: this.members.find(
              (m) => m.membershipId === data.membershipId,
            )?.companyAccess,
          });
          const created = { ...data, tenantId, assignedAt: NOW };
          this.assigned.push(created);
          return created;
        },
        delete: async (tenantId, membershipId, roleId) => {
          write('delete');
          const found = await this.in(tenantId, () => this.assigned);
          const revoked = found.filter(is(membershipId, roleId));
          this.assigned = this.assigned.filter((a) => !revoked.includes(a));
        },
      },
      administrators: {
        countActiveAdministrators: async (tenantId, excluded) => {
          steps.push('count');
          this.counts += 1;
          await this.in(tenantId, () => []);
          return this.administrators(tenantId, excluded).length;
        },
      },
    };
  }

  /** Membresías administradoras del tenant (contracts/API.md §11.5). */
  administrators(
    tenantId: string,
    excluded?: ExcludedAssignment,
  ): readonly string[] {
    return this.members
      .filter(
        (m) =>
          m.tenantId === tenantId && m.companyAccess.kind === 'unrestricted',
      )
      .map(({ membershipId }) => membershipId)
      .filter((membershipId) =>
        this.assigned.some(
          (a) =>
            a.tenantId === tenantId &&
            a.membershipId === membershipId &&
            !(
              a.membershipId === excluded?.excludingMembershipId &&
              a.roleId === excluded.excludingRoleId
            ) &&
            this.roles.some((r) => r.id === a.roleId && isAdministratorRole(r)),
        ),
      );
  }

  private async in<T extends { readonly tenantId: string | null }>(
    tenantId: string,
    rows: () => readonly T[],
  ): Promise<T[]> {
    this.tenants.push(tenantId);
    await nextTurn();
    return rows().filter((row) => this.leaky || row.tenantId === tenantId);
  }

  private async lock(key: string): Promise<() => void> {
    const previous = this.locks.get(key);
    let release: () => void = () => undefined;
    this.locks.set(
      key,
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    await previous;
    return release;
  }
}

const PERMISSIONS = [
  'roles:read',
  'roles:update',
  'role-assignments:read',
  'role-assignments:create',
  'role-assignments:delete',
];
const ACTOR: AuthorizationContext = {
  userId: 'usuario-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: UNRESTRICTED,
  roles: [],
  permissions: PERMISSIONS,
};
const RESTRICTED: AuthorizationContext = {
  ...ACTOR,
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: only('e-1', 'e-2'),
};
const PLATFORM: AuthorizationContext = {
  ...ACTOR,
  scope: 'platform',
  tenantId: null,
  companyAccess: { kind: 'unrestricted' },
};

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
interface Result {
  readonly status: number;
  readonly body: unknown;
  readonly cacheControl: string | null;
}

/** App con la configuración HTTP real; `store` undefined deja el de runtime. */
async function startApp(
  getContext: () => AuthorizationContext | null,
  store?: InMemoryGrants,
  record?: AuditSink['record'],
) {
  const builder = Test.createTestingModule({ imports: [RbacModule.forRoot()] })
    .overrideProvider(AUTHORIZATION_CONTEXT_PROVIDER)
    .useValue({ getContext: () => Promise.resolve(getContext()) });
  if (store) {
    for (const port of [
      RoleGrantTransactions,
      MembershipRepository,
      RoleAssignmentRepository,
    ]) {
      builder.overrideProvider(port).useValue(store);
    }
  }
  if (record) builder.overrideProvider(AuditSink).useValue({ record });
  const app = (
    await builder.compile()
  ).createNestApplication<NestExpressApplication>({ logger: false });
  configureHttpApp(app, { NODE_ENV: 'test' }, silentLogger);
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api/v1`;
  const call = async (
    method: Method,
    path: string,
    body?: unknown,
  ): Promise<Result> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'x-request-id': 'req-1',
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
      cacheControl: res.headers.get('cache-control'),
    };
  };
  return { app, call };
}

const envelope = (
  code: keyof typeof ERROR_CATALOG | keyof typeof RBAC_ERRORS,
  details?: object[],
): Result => {
  const { status, message } = { ...ERROR_CATALOG, ...RBAC_ERRORS }[code];
  return {
    status,
    body: {
      error: { code, message, requestId: 'req-1', ...(details && { details }) },
    },
    cacheControl: 'no-store',
  };
};
const invalid = (...issues: [field: string, issue: string][]) =>
  envelope(
    'VALIDATION_FAILED',
    issues.map(([field, issue]) => ({ field, issue })),
  );
const NOT_FOUND = envelope('NOT_FOUND');
const ESCALATION = envelope('RBAC_PRIVILEGE_ESCALATION');
const NO_CONTENT: Result = {
  status: 204,
  body: undefined,
  cacheControl: 'no-store',
};

type Request = [Method, path: string, body?: unknown];
const putKeys = (roleId: string, permissionKeys: unknown): Request => [
  'PUT',
  `/roles/${roleId}/permissions`,
  { permissionKeys },
];
const list = (membershipId: string): Request => [
  'GET',
  `/role-assignments?membershipId=${membershipId}`,
];
const assign = (membershipId: string, roleId: string): Request => [
  'POST',
  '/role-assignments',
  { membershipId, roleId },
];
const revoke = (membershipId: string, roleId: string): Request => [
  'DELETE',
  `/role-assignments/${membershipId}/${roleId}`,
];

describe('permisos y asignaciones de roles (BE-05-006)', () => {
  let context: AuthorizationContext | null;
  const store = new InMemoryGrants();
  const record = jest.fn<Promise<void>, unknown[]>();
  let app: NestExpressApplication;
  let call: Awaited<ReturnType<typeof startApp>>['call'];

  beforeAll(async () => {
    ({ app, call } = await startApp(() => context, store, record));
  });
  afterAll(() => app.close());
  beforeEach(() => {
    context = ACTOR;
    store.reset();
    record.mockReset().mockResolvedValue(undefined);
  });

  /** Datos guardados, para comprobar que nada cambia. */
  const saved = () =>
    structuredClone({ roles: store.roles, assigned: store.assigned });
  /** Eventos completos: ni claves de permiso, ni nombres, ni otros datos. */
  const audited = (...events: object[]) =>
    events.map((event) => [
      {
        actor: { type: 'user', id: 'usuario-a' },
        tenantId: 'tenant-a',
        requestId: 'req-1',
        ...event,
      },
    ]);
  /** `changes`: si se añaden o se quitan permisos, sin sus claves. */
  const roleEvent = (
    resourceId: string,
    changes: readonly string[],
    reason?: string,
  ) => ({
    action: 'role.permissions.update',
    resourceType: 'role',
    resourceId,
    changes: changes.map((change) => ({ field: 'permissions', change })),
    ...(reason ? { outcome: 'denied', reason } : { outcome: 'succeeded' }),
  });
  const assignmentEvent = (
    operation: 'create' | 'delete',
    resourceId: string,
    reason?: string,
  ) => ({
    action: `role-assignment.${operation}`,
    resourceType: 'role-assignment',
    resourceId,
    ...(reason ? { outcome: 'denied', reason } : { outcome: 'succeeded' }),
  });

  describe('operaciones permitidas', () => {
    it('PUT sustituye todos los permisos, y repetirlo no cambia nada', async () => {
      store.roles = [role('r-1', { permissionKeys: ['audit:read'] })];
      const request = putKeys('r-1', [
        'roles:update',
        'roles:read',
        'roles:update',
      ]);
      const expected: Result = {
        status: 200,
        body: {
          id: 'r-1',
          name: 'Rol r-1',
          type: 'custom',
          scope: 'tenant',
          tenantId: 'tenant-a',
          permissionKeys: ['roles:update', 'roles:read'],
          permissionCount: 2,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-06-01T12:30:00.000Z',
        },
        cacheControl: 'no-store',
      };
      expect(await call(...request)).toEqual(expected);
      const after = saved();

      // El mismo conjunto, también en otro orden: ni se guarda ni se audita.
      store.roles[0] = { ...store.roles[0], updatedAt: CREATED_AT };
      for (const keys of [
        ['roles:update', 'roles:read'],
        ['roles:read', 'roles:update'],
      ]) {
        expect((await call(...putKeys('r-1', keys))).body).toMatchObject({
          permissionKeys: after.roles[0].permissionKeys,
          updatedAt: '2026-01-01T00:00:00.000Z',
        });
      }
      expect(record.mock.calls).toEqual(
        audited(roleEvent('r-1', ['added', 'removed'])),
      );
    });

    it('PUT conserva o quita claves que el actor no tiene (§11.4)', async () => {
      store.roles = [
        role('r-1', { permissionKeys: ['audit:read', 'roles:delete'] }),
      ];
      expect(
        (await call(...putKeys('r-1', ['audit:read', 'roles:read']))).body,
      ).toMatchObject({ permissionKeys: ['audit:read', 'roles:read'] });
      expect((await call(...putKeys('r-1', []))).body).toMatchObject({
        permissionKeys: [],
        permissionCount: 0,
      });
      // Mismo tamaño, distintas claves: sí es un cambio.
      await call(...putKeys('r-1', ['roles:read']));
      await call(...putKeys('r-1', ['roles:update']));
      expect(store.roles[0].permissionKeys).toEqual(['roles:update']);
      expect(record.mock.calls).toEqual(
        audited(
          roleEvent('r-1', ['added', 'removed']),
          roleEvent('r-1', ['removed']),
          roleEvent('r-1', ['added']),
          roleEvent('r-1', ['added', 'removed']),
        ),
      );
    });

    it('POST asigna con 201 y, si ya existía, responde 200 sin duplicar', async () => {
      store.roles = [role('r-1')];
      store.members = [membership('m-1')];
      const body = {
        membershipId: 'm-1',
        roleId: 'r-1',
        assignedAt: '2026-06-01T12:30:00.000Z',
        assignedBy: 'usuario-a',
      };
      const created = { status: 201, body, cacheControl: 'no-store' };
      expect(await call(...assign('m-1', 'r-1'))).toEqual(created);
      expect(await call(...assign('m-1', 'r-1'))).toEqual({
        ...created,
        status: 200,
      });
      expect(store.assigned).toHaveLength(1);
      expect(await call(...list('m-1'))).toEqual({
        status: 200,
        body: { items: [body] },
        cacheControl: 'no-store',
      });
      expect(record.mock.calls).toEqual(
        audited(assignmentEvent('create', 'm-1/r-1')),
      );
    });

    it('DELETE revoca solo esa asignación, y repetirlo responde 204', async () => {
      store.roles = [role('r-1'), role('r-2')];
      store.members = [membership('m-1'), membership('m-2')];
      const others = [assignment('m-1', 'r-2'), assignment('m-2', 'r-1')];
      store.assigned = [assignment('m-1', 'r-1'), ...others];
      expect(await call(...revoke('m-1', 'r-1'))).toEqual(NO_CONTENT);
      expect(store.assigned).toEqual(others);
      expect(await call(...revoke('m-1', 'r-1'))).toEqual(NO_CONTENT);
      expect(record.mock.calls).toEqual(
        audited(assignmentEvent('delete', 'm-1/r-1')),
      );
    });

    it('GET devuelve solo las de esa membresía, o ninguna', async () => {
      store.members = [membership('m-1'), membership('m-2')];
      store.assigned = [assignment('m-2', 'r-1')];
      expect((await call(...list('m-1'))).body).toEqual({ items: [] });
      // Los demás parámetros se ignoran.
      expect(
        (await call('GET', '/role-assignments?membershipId=m-2&tenantId=b'))
          .body,
      ).toMatchObject({ items: [{ membershipId: 'm-2', roleId: 'r-1' }] });
      expect(record).not.toHaveBeenCalled();
    });

    it('un rol de sistema sí se asigna y se revoca', async () => {
      store.roles = [adminRole('admin')];
      store.members = [membership('m-1'), membership('m-2')];
      store.assigned = [assignment('m-2', 'admin')];
      expect((await call(...assign('m-1', 'admin'))).status).toBe(201);
      expect((await call(...revoke('m-1', 'admin'))).status).toBe(204);
    });

    it('un cambio guardado se responde aunque falle la auditoría', async () => {
      record.mockRejectedValue(new Error('sink caído'));
      store.roles = [role('r-1')];
      store.members = [membership('m-1')];
      expect((await call(...putKeys('r-1', []))).status).toBe(200);
      expect((await call(...assign('m-1', 'r-1'))).status).toBe(201);
      expect((await call(...revoke('m-1', 'r-1'))).status).toBe(204);
    });
  });

  describe('aislamiento por tenant', () => {
    /** Rol o membresía que no son del tenant, en cada endpoint. */
    const OUTSIDE: Request[] = [
      ...['r-b', 's-b', 'p'].flatMap((id) => [
        putKeys(id, ['audit:read']),
        assign('m-1', id),
        revoke('m-1', id),
      ]),
      ...['m-b', 'm-p'].flatMap((id) => [
        list(id),
        assign(id, 'r-1'),
        revoke(id, 'r-1'),
      ]),
      assign('m-b', 'r-b'),
      revoke('m-b', 'r-b'),
    ];
    const MISSING: Request[] = [
      putKeys('no', ['audit:read']),
      list('no'),
      assign('m-1', 'no'),
      assign('no', 'r-1'),
      revoke('m-1', 'no'),
      revoke('no', 'r-1'),
    ];

    beforeEach(() => {
      store.roles = [
        role('r-1'),
        role('r-b', { tenantId: 'tenant-b' }),
        adminRole('s-b', { tenantId: 'tenant-b' }),
        PLATFORM_ROLE,
      ];
      store.members = [
        membership('m-1', { companyAccess: only('e-1') }),
        membership('m-b', {
          tenantId: 'tenant-b',
          companyAccess: only('e-1'),
        }),
        membership('m-p', { tenantId: null }),
      ];
      store.assigned = [
        assignment('m-b', 'r-b', 'tenant-b'),
        assignment('m-b', 's-b', 'tenant-b'),
      ];
    });

    it.each([...OUTSIDE, ...MISSING])(
      '%s %s %j responde 404, igual que un id inexistente',
      async (...request) => {
        const before = saved();
        for (const actor of [ACTOR, RESTRICTED]) {
          context = actor;
          expect(await call(...request)).toEqual(NOT_FOUND);
        }
        expect(saved()).toEqual(before);
        expect(new Set(store.tenants)).toEqual(new Set(['tenant-a']));
        expect(record).not.toHaveBeenCalled();
      },
    );

    it.each(OUTSIDE)(
      '%s %s %j: segunda barrera si el adaptador no filtra por tenant',
      async (...request) => {
        store.leaky = true;
        const before = saved();
        for (const actor of [ACTOR, RESTRICTED]) {
          context = actor;
          expect(await call(...request)).toEqual(NOT_FOUND);
        }
        expect(saved()).toEqual(before);
        expect(store.counts).toBe(0);
        // Leer no se audita; lo demás, con el motivo real.
        const denied = request[0] === 'GET' ? 0 : 2;
        expect(record).toHaveBeenCalledTimes(denied);
        for (const [event] of record.mock.calls) {
          expect(event).toMatchObject({
            outcome: 'denied',
            reason: 'out_of_scope',
            tenantId: 'tenant-a',
          });
          // Nada de lo que tiene el recurso ajeno.
          expect(event).not.toHaveProperty('changes');
        }
      },
    );

    it.each([0, 1])(
      'GET se anula con una asignación ajena en la posición %i',
      async (position) => {
        store.leaky = true;
        store.assigned = [0, 1].map((i) =>
          assignment('m-1', `r-${i}`, i === position ? 'tenant-b' : undefined),
        );
        expect(await call(...list('m-1'))).toEqual(NOT_FOUND);
      },
    );
  });

  describe('permiso de la ruta', () => {
    it.each<[string, Request]>([
      ['roles:update', putKeys('r-1', [])],
      ['role-assignments:read', list('m-1')],
      ['role-assignments:create', assign('m-1', 'r-1')],
      ['role-assignments:delete', revoke('m-1', 'r-1')],
    ])('exige exactamente %s', async (permission, request) => {
      store.roles = [role('r-1', { permissionKeys: [] })];
      store.members = [membership('m-1')];
      const denied: AuthorizationContext[] = [
        { ...ACTOR, permissions: PERMISSIONS.filter((k) => k !== permission) },
        { ...ACTOR, scope: 'self', tenantId: 'tenant-a' },
        // En plataforma, los roles son de solo lectura (D-9).
        PLATFORM,
        { ...PLATFORM, permissions: ['platform-roles:read'] },
      ];
      for (const actor of denied) {
        context = actor;
        expect(await call(...request)).toEqual(envelope('FORBIDDEN'));
      }
      context = null;
      expect(await call(...request)).toEqual(envelope('UNAUTHENTICATED'));
      expect(store.tenants).toEqual([]);

      context = { ...ACTOR, permissions: [permission] };
      expect((await call(...request)).status).toBeLessThan(300);
    });
  });

  describe('PUT /roles/{roleId}/permissions: reglas', () => {
    it.each([
      [
        'una clave que el actor no tiene',
        ['roles:read', 'audit:read'],
        ESCALATION,
        'permission_not_held',
        ['added', 'removed'],
      ],
      [
        'una clave de plataforma',
        ['platform-roles:read'],
        ESCALATION,
        'platform_permission_in_tenant_role',
        ['added', 'removed'],
      ],
      [
        'claves fuera del catálogo, también si el rol ya las tenía',
        ['vieja:read', 'audit:read', 'x:read', 'x:read'],
        envelope(
          'RBAC_UNKNOWN_PERMISSION',
          ['vieja:read', 'x:read'].map((key) => ({
            field: 'permissionKeys',
            issue: 'unknown_permission',
            key,
          })),
        ),
        'unknown_permission',
        ['added'],
      ],
    ])('no guarda %s', async (_label, keys, expected, reason, changes) => {
      store.roles = [role('r-1', { permissionKeys: ['vieja:read'] })];
      const before = saved();
      expect(await call(...putKeys('r-1', keys))).toEqual(expected);
      expect(saved()).toEqual(before);
      expect(record.mock.calls).toEqual(
        audited(roleEvent('r-1', changes, reason)),
      );
    });

    it('un rol de sistema con permisos mal formados: 422 y evento sin `changes`', async () => {
      store.roles = [
        role('r-1', { type: 'system', permissionKeys: undefined as never }),
      ];
      expect(await call(...putKeys('r-1', ['roles:read']))).toEqual(
        envelope('RBAC_SYSTEM_ROLE_IMMUTABLE'),
      );
      expect(record.mock.calls).toEqual(
        audited({
          action: 'role.permissions.update',
          resourceType: 'role',
          resourceId: 'r-1',
          outcome: 'denied',
          reason: 'system_role_immutable',
        }),
      );
    });

    it('un rol de sistema no cambia, tampoco con el mismo conjunto', async () => {
      store.roles = [adminRole('admin')];
      const before = saved();
      for (const keys of [
        [],
        before.roles[0].permissionKeys,
        // Antes que cualquier otra regla.
        ['x:read'],
        ['audit:read'],
      ]) {
        expect(await call(...putKeys('admin', keys))).toEqual(
          envelope('RBAC_SYSTEM_ROLE_IMMUTABLE'),
        );
      }
      expect(saved()).toEqual(before);
      expect(record.mock.calls[0]).toEqual(
        audited(roleEvent('admin', ['removed'], 'system_role_immutable'))[0],
      );
    });

    it('un actor restringido a empresas no los cambia, ni para quitarlos', async () => {
      context = RESTRICTED;
      store.roles = [role('r-1')];
      const before = saved();
      for (const keys of [['roles:read'], []]) {
        expect(await call(...putKeys('r-1', keys))).toEqual(ESCALATION);
      }
      expect(saved()).toEqual(before);
      expect(record.mock.calls[0]).toEqual(
        audited(roleEvent('r-1', [], 'company_restricted_actor'))[0],
      );
    });
  });

  describe('asignar: reglas', () => {
    it.each([
      ['a otro usuario', {}],
      ['a uno mismo', { userId: 'usuario-a' }],
    ])(
      'no asigna %s un rol con permisos no poseídos, aunque ya lo tuviera',
      async (_label, overrides) => {
        store.members = [membership('m-1', overrides)];
        // Una clave retirada del catálogo tampoco la tiene nadie.
        for (const key of ['audit:read', 'retirada:read']) {
          store.roles = [role('r-1', { permissionKeys: ['roles:read', key] })];
          for (const assigned of [[], [assignment('m-1', 'r-1')]]) {
            store.assigned = assigned;
            const before = saved();
            record.mockClear();
            expect(await call(...assign('m-1', 'r-1'))).toEqual(ESCALATION);
            expect(saved()).toEqual(before);
            expect(record.mock.calls).toEqual(
              audited(
                assignmentEvent('create', 'm-1/r-1', 'permission_not_held'),
              ),
            );
          }
        }
      },
    );
  });

  describe('asignar un rol de sistema sin tener sus permisos', () => {
    it.each<[string, AuthorizationContext, Partial<TargetMembership>]>([
      ['a otro usuario', ACTOR, {}],
      ['a uno mismo', ACTOR, { userId: 'usuario-a' }],
      [
        'a uno mismo, restringido a empresas',
        RESTRICTED,
        { userId: 'usuario-a', companyAccess: only('e-1') },
      ],
    ])('nadie se hace administrador: %s', async (_label, actor, overrides) => {
      context = {
        ...actor,
        permissions: PERMISSIONS.filter((key) => key !== 'roles:update'),
      };
      store.roles = [adminRole('admin')];
      store.members = [membership('m-1', overrides)];
      expect(await call(...assign('m-1', 'admin'))).toEqual(ESCALATION);
      expect(store.assigned).toEqual([]);
      expect(record.mock.calls).toEqual(
        audited(assignmentEvent('create', 'm-1/admin', 'permission_not_held')),
      );
    });
  });

  describe('actor restringido a empresas (D-11)', () => {
    beforeEach(() => {
      context = RESTRICTED;
      store.roles = [role('r-1'), role('r-2', { permissionKeys: ['x:read'] })];
    });

    it('lee, asigna y revoca dentro de sus empresas', async () => {
      store.members = [membership('m-1', { companyAccess: only('e-2') })];
      expect((await call(...list('m-1'))).status).toBe(200);
      expect((await call(...assign('m-1', 'r-1'))).status).toBe(201);
      expect((await call(...revoke('m-1', 'r-1'))).status).toBe(204);
    });

    it.each<[string, CompanyAccess]>([
      ['sin restricción', UNRESTRICTED],
      ['con una empresa ajena', only('e-1', 'e-9')],
      ['sin empresas', only()],
    ])('una membresía %s responde 404', async (_label, companyAccess) => {
      store.members = [membership('m-1', { companyAccess })];
      store.assigned = [assignment('m-1', 'r-1')];
      const before = saved();
      expect(await call(...list('m-1'))).toEqual(NOT_FOUND);
      // Tampoco 422 ni 204: revelarían que existe.
      for (const roleId of ['r-1', 'r-2']) {
        expect(await call(...assign('m-1', roleId))).toEqual(NOT_FOUND);
        expect(await call(...revoke('m-1', roleId))).toEqual(NOT_FOUND);
      }
      expect(saved()).toEqual(before);
      expect(record.mock.calls).toEqual(
        audited(
          ...['r-1', 'r-2'].flatMap((id) => [
            assignmentEvent('create', `m-1/${id}`, 'company_not_held'),
            assignmentEvent('delete', `m-1/${id}`, 'company_not_held'),
          ]),
        ),
      );
    });
  });

  describe('último administrador', () => {
    const LAST_ADMIN = envelope('RBAC_LAST_ADMIN');

    beforeEach(() => {
      store.roles = [adminRole('admin'), adminRole('admin-2'), role('r-1')];
      store.members = [membership('m-1'), membership('m-2')];
      store.assigned = [assignment('m-1', 'admin')];
    });

    it('no se revoca: 409, y se audita', async () => {
      const before = saved();
      expect(await call(...revoke('m-1', 'admin'))).toEqual(LAST_ADMIN);
      expect(saved()).toEqual(before);
      expect(record.mock.calls).toEqual(
        audited(assignmentEvent('delete', 'm-1/admin', 'last_administrator')),
      );
    });

    it('si el otro administrador está restringido, también es 409', async () => {
      store.members[1] = membership('m-2', { companyAccess: only('e-1') });
      store.assigned.push(assignment('m-2', 'admin-2'));
      expect(await call(...revoke('m-1', 'admin'))).toEqual(LAST_ADMIN);
      // Al restringido sí se le revoca, sin contar.
      store.counts = 0;
      expect(await call(...revoke('m-2', 'admin-2'))).toEqual(NO_CONTENT);
      expect(store.counts).toBe(0);
    });

    it.each(['m-1', 'm-2'])(
      'se revoca si %s conserva otro rol administrador',
      async (membershipId) => {
        store.assigned.push(assignment(membershipId, 'admin-2'));
        expect(await call(...revoke('m-1', 'admin'))).toEqual(NO_CONTENT);
      },
    );

    it('lo que no estaba asignado responde 204 sin contar ni auditar', async () => {
      // Sin administradores: contar daría 409.
      store.assigned = [];
      expect(await call(...revoke('m-1', 'admin'))).toEqual(NO_CONTENT);
      expect(store.counts).toBe(0);
      expect(record).not.toHaveBeenCalled();
    });
  });

  describe('concurrencia (M-3 de BE-05-007 y M-1 de BE-05-008)', () => {
    /** Una petición, u otra transacción del tenant que aún no tiene endpoint. */
    type Attempt =
      | readonly [actor: AuthorizationContext, request: Request]
      | (() => Promise<{ readonly status: number }>);
    const OWNER = { ...ACTOR, permissions: [...PERMISSIONS, 'audit:read'] };

    /**
     * Envía las dos peticiones, en ese orden, y no deja empezar ninguna
     * transacción hasta que han llegado ambas.
     */
    const race = async (first: Attempt, second: Attempt) => {
      let start: () => void = () => undefined;
      store.start = new Promise((resolve) => {
        start = resolve;
      });
      const send = (attempt: Attempt) => {
        if (typeof attempt === 'function') return attempt();
        const [actor, request] = attempt;
        context = actor;
        return call(...request);
      };
      const arrival = async (count: number) => {
        while (store.arrived < count) await nextTurn();
      };
      const pending = [send(first)];
      await arrival(1);
      pending.push(send(second));
      await arrival(2);
      start();
      const results = await Promise.all(pending);
      return results.map(({ status }) => status);
    };

    describe('dos revocaciones de administradores con roles distintos', () => {
      const revokeBoth = () => {
        store.roles = [adminRole('admin'), adminRole('admin-2')];
        store.members = [membership('m-1'), membership('m-2')];
        store.assigned = [
          assignment('m-1', 'admin'),
          assignment('m-2', 'admin-2'),
        ];
        return race(
          [ACTOR, revoke('m-1', 'admin')],
          [ACTOR, revoke('m-2', 'admin-2')],
        );
      };

      it('una responde 409 y el tenant conserva un administrador', async () => {
        expect(await revokeBoth()).toEqual([204, 409]);
        expect(store.administrators('tenant-a')).toEqual(['m-2']);
        expect(record.mock.calls).toHaveLength(2);
        expect(record.mock.calls).toEqual(
          expect.arrayContaining(
            audited(
              assignmentEvent('delete', 'm-1/admin'),
              assignmentEvent('delete', 'm-2/admin-2', 'last_administrator'),
            ),
          ),
        );
      });

      // Control: demuestra que la prueba intercala de verdad las operaciones.
      it.each<Locking>(['role', 'none'])(
        'con el bloqueo «%s», el tenant se quedaría sin ninguno',
        async (locking) => {
          store.locking = locking;
          expect(await revokeBoth()).toEqual([204, 204]);
          expect(store.administrators('tenant-a')).toEqual([]);
        },
      );
    });

    it('también con el mismo rol', async () => {
      store.roles = [adminRole('admin')];
      store.members = [membership('m-1'), membership('m-2')];
      store.assigned = [assignment('m-1', 'admin'), assignment('m-2', 'admin')];
      expect(
        await race(
          [ACTOR, revoke('m-1', 'admin')],
          [ACTOR, revoke('m-2', 'admin')],
        ),
      ).toEqual([204, 409]);
    });

    /** Con el bloqueo del puerto y, como control, sin ninguno. */
    it.each<[Locking, number[], string[]]>([
      ['tenant', [200, 422], []],
      ['none', [200, 200], ['audit:read']],
    ])(
      'PUT y PUT: no se conserva una clave que otro acaba de quitar (%s)',
      async (locking, statuses, keys) => {
        store.locking = locking;
        store.roles = [role('r-1', { permissionKeys: ['audit:read'] })];
        expect(
          await race(
            [OWNER, putKeys('r-1', [])],
            // Leería que ya la tenía: conservarla no sería otorgarla.
            [ACTOR, putKeys('r-1', ['audit:read', 'roles:read'])],
          ),
        ).toEqual(statuses);
        expect(
          store.roles[0].permissionKeys.filter((key) => key === 'audit:read'),
        ).toEqual(keys);
      },
    );

    it.each<[Locking, number[], number]>([
      ['tenant', [200, 422], 0],
      ['none', [200, 201], 1],
    ])(
      'PUT y POST: no se asigna un permiso recién añadido al rol (%s)',
      async (locking, statuses, assigned) => {
        store.locking = locking;
        store.roles = [role('r-1')];
        store.members = [membership('m-1')];
        expect(
          await race(
            [OWNER, putKeys('r-1', ['roles:read', 'audit:read'])],
            [ACTOR, assign('m-1', 'r-1')],
          ),
        ).toEqual(statuses);
        expect(store.assigned).toHaveLength(assigned);
      },
    );

    it.each<[Locking, number[], number]>([
      ['tenant', [201, 200], 1],
      ['none', [201, 201], 2],
    ])(
      'POST y POST: la misma asignación no se duplica (%s)',
      async (locking, statuses, assigned) => {
        store.locking = locking;
        store.roles = [role('r-1')];
        store.members = [membership('m-1')];
        const request = assign('m-1', 'r-1');
        expect(await race([ACTOR, request], [ACTOR, request])).toEqual(
          statuses,
        );
        expect(store.assigned).toHaveLength(assigned);
        expect(record).toHaveBeenCalledTimes(assigned);
      },
    );

    it.each<[Locking, string[]]>([
      ['tenant', ['roles:read']],
      ['none', ['roles:read', 'audit:read']],
    ])(
      'POST y PUT: al guardar, el rol tiene los permisos comprobados (%s)',
      async (locking, keys) => {
        store.locking = locking;
        store.roles = [role('r-1')];
        store.members = [membership('m-1')];
        expect(
          await race(
            [ACTOR, assign('m-1', 'r-1')],
            [OWNER, putKeys('r-1', ['roles:read', 'audit:read'])],
          ),
        ).toEqual([201, 200]);
        expect(store.granted).toMatchObject([{ keys }]);
      },
    );

    it.each<[Locking, number]>([
      ['tenant', 1],
      ['none', 2],
    ])(
      'DELETE y DELETE: la misma revocación se audita una vez (%s)',
      async (locking, events) => {
        store.locking = locking;
        store.roles = [role('r-1')];
        store.members = [membership('m-1')];
        store.assigned = [assignment('m-1', 'r-1')];
        const request = revoke('m-1', 'r-1');
        expect(await race([ACTOR, request], [ACTOR, request])).toEqual([
          204, 204,
        ]);
        expect(record).toHaveBeenCalledTimes(events);
      },
    );

    describe('mientras cambia el alcance de empresa de la membresía', () => {
      /** Cambia `m-1` en su propia transacción, con el bloqueo del puerto. */
      const changeAccess =
        (companyAccess: CompanyAccess, when = () => true) =>
        () =>
          store.run('tenant-a', async () => {
            await nextTurn();
            if (when()) {
              store.members[0] = membership('m-1', { companyAccess });
              store.assigned = store.assigned.filter(
                (a) => a.membershipId === 'm-1',
              );
            }
            return { status: 200 };
          });

      it('no se asigna a una membresía que ya salió de las empresas del actor', async () => {
        const reset = () => {
          store.reset();
          store.roles = [role('r-1')];
          store.members = [membership('m-1', { companyAccess: only('e-1') })];
        };
        const post: Attempt = [RESTRICTED, assign('m-1', 'r-1')];
        const move = changeAccess(only('e-9'));

        reset();
        expect(await race(post, move)).toEqual([201, 200]);
        expect(store.granted).toMatchObject([{ access: only('e-1') }]);
        reset();
        expect(await race(move, post)).toEqual([200, 404]);
        expect(store.granted).toEqual([]);
      });

      it('no se revoca sin contar a quien pasa a ser el único administrador', async () => {
        const reset = () => {
          store.reset();
          store.roles = [adminRole('admin')];
          store.members = [
            membership('m-1', { companyAccess: only('e-1') }),
            membership('m-2'),
          ];
          store.assigned = [
            assignment('m-1', 'admin'),
            assignment('m-2', 'admin'),
          ];
        };
        const remove: Attempt = [ACTOR, revoke('m-1', 'admin')];
        // Quita la restricción a m-1 y revoca a m-2, solo si m-1 aún es admin.
        const relieve = changeAccess(UNRESTRICTED, () =>
          store.assigned.some((a) => a.membershipId === 'm-1'),
        );

        reset();
        expect(await race(remove, relieve)).toEqual([204, 200]);
        expect(store.administrators('tenant-a')).toEqual(['m-2']);
        reset();
        expect(await race(relieve, remove)).toEqual([200, 409]);
        expect(store.administrators('tenant-a')).toEqual(['m-1']);
      });
    });

    /** Cada escritura con las lecturas de las que depende. */
    const WRITES: [Request, steps: string[], status: number][] = [
      [putKeys('r-1', []), ['role', 'replacePermissions'], 200],
      [
        assign('m-2', 'r-1'),
        ['role', 'membership', 'assignment', 'create'],
        201,
      ],
      [
        revoke('m-1', 'admin'),
        ['role', 'membership', 'assignment', 'count', 'delete'],
        204,
      ],
    ];
    const seed = () => {
      store.roles = [role('r-1'), adminRole('admin')];
      store.members = [membership('m-1'), membership('m-2')];
      store.assigned = [assignment('m-1', 'admin'), assignment('m-2', 'admin')];
    };

    it.each(WRITES)(
      '%j: lee y escribe en una sola transacción',
      async (request, steps, status) => {
        seed();
        expect((await call(...request)).status).toBe(status);
        expect(store.attempts).toEqual([steps]);
      },
    );

    it.each(WRITES)('%j: se audita después de confirmar', async (request) => {
      seed();
      const commits: number[] = [];
      record.mockImplementation(() => {
        commits.push(store.commits);
        return Promise.resolve();
      });
      await call(...request);
      expect(commits).toEqual([1]);
    });

    describe.each<[string, 'conflicts' | 'commitConflicts']>([
      ['dentro de `work`', 'conflicts'],
      ['al confirmar', 'commitConflicts'],
    ])('conflicto de serialización %s', (_when, conflicts) => {
      it.each(WRITES)(
        '%j: se repite entera y el cambio se audita una sola vez',
        async (request, steps, status) => {
          seed();
          store[conflicts] = MAX_ATTEMPTS - 1;
          expect((await call(...request)).status).toBe(status);
          expect(store.attempts).toEqual([steps, steps, steps]);
          expect(store.commits).toBe(1);
          expect(record.mock.calls).toEqual([
            [expect.objectContaining({ outcome: 'succeeded' })],
          ]);
        },
      );

      it.each(WRITES)(
        '%j: al agotar los intentos falla sin guardar ni auditar',
        async (request) => {
          seed();
          const before = saved();
          store[conflicts] = MAX_ATTEMPTS;
          expect(await call(...request)).toEqual(envelope('INTERNAL_ERROR'));
          expect(store.attempts).toHaveLength(MAX_ATTEMPTS);
          expect(saved()).toEqual(before);
          expect(record).not.toHaveBeenCalled();
        },
      );
    });
  });

  describe('validación de la entrada', () => {
    it.each<[string, Request, Result]>([
      [
        'PUT sin permissionKeys',
        ['PUT', '/roles/r-1/permissions', {}],
        invalid(['permissionKeys', 'required']),
      ],
      ...[null, 'roles:read', ['roles:read', 1], { 0: 'roles:read' }].map(
        (keys): [string, Request, Result] => [
          `PUT con permissionKeys ${JSON.stringify(keys)}`,
          putKeys('r-1', keys),
          invalid(['permissionKeys', 'invalid_type']),
        ],
      ),
      [
        'PUT con campos desconocidos',
        ['PUT', '/roles/r-1/permissions', { permissionKeys: [], name: 'x' }],
        invalid(['name', 'unknown_field']),
      ],
      [
        'PUT con un array',
        ['PUT', '/roles/r-1/permissions', []],
        invalid(['body', 'invalid_type']),
      ],
      [
        'PUT sin cuerpo',
        ['PUT', '/roles/r-1/permissions'],
        invalid(['body', 'invalid_type']),
      ],
      [
        'POST sin campos',
        ['POST', '/role-assignments', {}],
        invalid(['membershipId', 'required'], ['roleId', 'required']),
      ],
      [
        'POST con todos los errores a la vez',
        [
          'POST',
          '/role-assignments',
          { membershipId: 7, roleId: '', tenantId: 'tenant-b' },
        ],
        invalid(
          ['tenantId', 'unknown_field'],
          ['membershipId', 'invalid_type'],
          ['roleId', 'invalid'],
        ),
      ],
      [
        'POST con un array',
        ['POST', '/role-assignments', []],
        invalid(['body', 'invalid_type']),
      ],
      ...['\u0000', '\n', '\u007f'].map((char): [string, Request, Result] => [
        `POST con ${JSON.stringify(char)} en los ids`,
        assign(`m${char}`, `${char}r`),
        invalid(['membershipId', 'invalid'], ['roleId', 'invalid']),
      ]),
      [
        'GET sin membershipId',
        ['GET', '/role-assignments'],
        invalid(['membershipId', 'required']),
      ],
      ...['', '%00', 'm-1%00', 'm%1F', 'm%7F', 'm-1&membershipId=m-2'].map(
        (id): [string, Request, Result] => [
          `GET con membershipId=${id}`,
          list(id),
          invalid(['membershipId', 'invalid']),
        ],
      ),
    ])('400: %s, sin llegar al puerto', async (_label, request, expected) => {
      expect(await call(...request)).toEqual(expected);
      expect(store.tenants).toEqual([]);
    });

    it.each<Request>([
      putKeys('%00', []),
      putKeys('r-1%1F', []),
      revoke('%00', 'r-1'),
      revoke('m-1', '%00'),
      revoke('m-1', 'r%0A1'),
      revoke('m%7F', 'r-1'),
    ])(
      '%s %s: un id de ruta con caracteres de control es 404 sin llegar al puerto',
      async (...request) => {
        expect(await call(...request)).toEqual(NOT_FOUND);
        expect(store.tenants).toEqual([]);
      },
    );
  });
});

describe('permisos y asignaciones en runtime, sin persistencia (ADR-009)', () => {
  let app: NestExpressApplication;
  let call: Awaited<ReturnType<typeof startApp>>['call'];

  beforeAll(async () => {
    // Solo se sustituye la sesión, que tampoco existe todavía (ADR-004).
    ({ app, call } = await startApp(() => ACTOR));
  });
  afterAll(() => app.close());

  it('los puertos registrados son los que responden 503', async () => {
    for (const port of [
      RoleGrantTransactions,
      MembershipRepository,
      RoleAssignmentRepository,
    ]) {
      expect(app.get(port)).toBeInstanceOf(UnavailableRoleGrantStore);
    }
    await expect(
      app.get(RoleAssignmentRepository).listByMembership('tenant-a', 'm-1'),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it.each([
    putKeys('r-1', []),
    list('m-1'),
    assign('m-1', 'r-1'),
    revoke('m-1', 'r-1'),
  ])('%s %s responde 503 con envelope', async (...request) => {
    expect(await call(...request)).toEqual(envelope('SERVICE_UNAVAILABLE'));
  });

  it('OpenAPI publica las rutas con sus parámetros, cuerpos y respuestas', () => {
    const { paths } = buildOpenApiDocument(app);
    const statuses = (operation?: OperationObject) =>
      Object.keys(operation?.responses ?? {});
    const parameters = (operation?: OperationObject) =>
      operation?.parameters?.flatMap((p) => ('name' in p ? [p.name] : []));
    const required = (operation?: OperationObject) =>
      operation?.requestBody && 'content' in operation.requestBody
        ? operation.requestBody.content['application/json'].schema
        : undefined;
    const put = paths['/roles/{roleId}/permissions'].put;
    const all = paths['/role-assignments'];
    const one = paths['/role-assignments/{membershipId}/{roleId}'].delete;

    expect([put, all.get, one].map(parameters)).toEqual([
      ['roleId'],
      ['membershipId'],
      ['membershipId', 'roleId'],
    ]);
    expect(required(put)).toMatchObject({ required: ['permissionKeys'] });
    expect(required(all.post)).toMatchObject({
      required: ['membershipId', 'roleId'],
    });
    expect([put, all.get, all.post, one].map(statuses)).toEqual([
      ['200', 'default'],
      ['200', 'default'],
      ['200', '201', 'default'],
      ['204', 'default'],
    ]);
  });
});
