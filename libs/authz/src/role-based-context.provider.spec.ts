import { Test } from '@nestjs/testing';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  AccessPolicy,
  AuthorizationIdentityProvider,
  AuthzModule,
  PermissionEvaluator,
  RoleAssignmentReadRepository,
  RoleReadRepository,
} from './index';
import type {
  AuthorizationContextProvider,
  AuthorizationIdentity,
  RoleAssignmentRecord,
  RoleRecord,
} from './index';

/** Adaptadores en memoria: solo existen en esta prueba. */
class InMemoryRoles extends RoleReadRepository {
  constructor(private readonly records: RoleRecord[]) {
    super();
  }

  findByIds(tenantId: string | null, roleIds: readonly string[]) {
    return Promise.resolve(
      this.records.filter(
        (role) => role.tenantId === tenantId && roleIds.includes(role.id),
      ),
    );
  }
}
class InMemoryAssignments extends RoleAssignmentReadRepository {
  constructor(private readonly records: RoleAssignmentRecord[]) {
    super();
  }

  findByMembership(tenantId: string | null, membershipId: string) {
    return Promise.resolve(
      this.records.filter(
        (assignment) =>
          assignment.tenantId === tenantId &&
          assignment.membershipId === membershipId,
      ),
    );
  }
}

const ROLES: RoleRecord[] = [
  {
    id: 'rol-a',
    name: 'Rol A',
    type: 'custom',
    scope: 'tenant',
    tenantId: 'tenant-a',
    active: true,
    permissionKeys: ['roles:read'],
  },
  {
    id: 'rol-b',
    name: 'Rol B',
    type: 'custom',
    scope: 'tenant',
    tenantId: 'tenant-b',
    active: true,
    permissionKeys: ['roles:delete'],
  },
  {
    id: 'rol-p',
    name: 'Rol P',
    type: 'system',
    scope: 'platform',
    tenantId: null,
    active: true,
    permissionKeys: ['platform-roles:read'],
  },
];
const ASSIGNMENTS: RoleAssignmentRecord[] = ROLES.map(({ id, tenantId }) => ({
  membershipId: 'membresia-a',
  roleId: id,
  tenantId,
}));

const IDENTITY: AuthorizationIdentity = {
  userId: 'usuario-a',
  membershipId: 'membresia-a',
  scope: 'tenant',
  tenantId: 'tenant-a',
  companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
};

async function setup(identity: unknown, withAdapters = true) {
  const getIdentity = jest.fn(() => Promise.resolve(identity));
  const builder = Test.createTestingModule({ imports: [AuthzModule.forRoot()] })
    .overrideProvider(AuthorizationIdentityProvider)
    .useValue({ getIdentity });
  if (withAdapters) {
    builder
      .overrideProvider(RoleReadRepository)
      .useValue(new InMemoryRoles(ROLES))
      .overrideProvider(RoleAssignmentReadRepository)
      .useValue(new InMemoryAssignments(ASSIGNMENTS));
  }
  const moduleRef = await builder.compile();
  return {
    provider: moduleRef.get<AuthorizationContextProvider>(
      AUTHORIZATION_CONTEXT_PROVIDER,
    ),
    getIdentity,
    findRoles: jest.spyOn(moduleRef.get(RoleReadRepository), 'findByIds'),
    findAssignments: jest.spyOn(
      moduleRef.get(RoleAssignmentReadRepository),
      'findByMembership',
    ),
  };
}

describe('contexto a partir de los roles (BE-05-004)', () => {
  it('lee los roles del tenant de la identidad y resuelve los permisos', async () => {
    const { provider, getIdentity, findRoles, findAssignments } =
      await setup(IDENTITY);
    const request = {};
    await expect(provider.getContext(request)).resolves.toEqual({
      userId: 'usuario-a',
      scope: 'tenant',
      tenantId: 'tenant-a',
      companyAccess: { kind: 'restricted', companyIds: ['e-1'] },
      roles: [{ id: 'rol-a', name: 'Rol A', type: 'custom' }],
      permissions: ['roles:read'],
    });
    expect(getIdentity).toHaveBeenCalledWith(request);
    expect(findAssignments).toHaveBeenCalledWith('tenant-a', 'membresia-a');
    expect(findRoles).toHaveBeenCalledWith('tenant-a', ['rol-a']);
  });

  it('en plataforma lee con tenantId null', async () => {
    const { provider, findRoles } = await setup({
      ...IDENTITY,
      scope: 'platform',
      tenantId: null,
      companyAccess: { kind: 'unrestricted' },
    });
    await expect(provider.getContext({})).resolves.toMatchObject({
      permissions: ['platform-roles:read'],
    });
    expect(findRoles).toHaveBeenCalledWith(null, ['rol-p']);
  });

  it('ignora los permisos que declare el adaptador de identidad', async () => {
    const { provider } = await setup({
      ...IDENTITY,
      permissions: ['roles:delete'],
    });
    await expect(provider.getContext({})).resolves.toMatchObject({
      permissions: ['roles:read'],
    });
  });

  it.each<[string, object]>([
    ['de tenant sin tenantId', { tenantId: null }],
    [
      'restringida sin empresas (M-1)',
      { companyAccess: { kind: 'restricted', companyIds: [] } },
    ],
  ])('una identidad %s no llega a leer roles', async (_label, overrides) => {
    const { provider, findRoles, findAssignments } = await setup({
      ...IDENTITY,
      ...overrides,
    });
    await expect(provider.getContext({})).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(findAssignments).not.toHaveBeenCalled();
    expect(findRoles).not.toHaveBeenCalled();
  });

  it('sin sesión no lee roles ni hay contexto', async () => {
    const { provider, findAssignments } = await setup(null, false);
    await expect(provider.getContext({})).resolves.toBeNull();
    expect(findAssignments).not.toHaveBeenCalled();
  });

  it('sin adaptador de persistencia, ambos puertos responden 503', async () => {
    const { provider, findRoles } = await setup(IDENTITY, false);
    const unavailable = { code: 'SERVICE_UNAVAILABLE' };
    await expect(provider.getContext({})).rejects.toMatchObject(unavailable);

    const { provider: onlyAssignments, findAssignments } = await setup(
      IDENTITY,
      false,
    );
    findAssignments.mockResolvedValue(ASSIGNMENTS);
    await expect(onlyAssignments.getContext({})).rejects.toMatchObject(
      unavailable,
    );
    expect(findRoles).not.toHaveBeenCalled();
  });

  it('el guard y los casos de uso comparten la misma política', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AuthzModule.forRoot()],
    }).compile();
    expect(moduleRef.get(PermissionEvaluator)).toBe(
      moduleRef.get(AccessPolicy),
    );
  });
});
