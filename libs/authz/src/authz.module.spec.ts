import { Test } from '@nestjs/testing';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  AuthzModule,
  PermissionCatalog,
} from './index';
import type {
  AuthorizationContextProvider,
  PermissionDefinition,
  PermissionScope,
} from './index';

describe('AuthzModule', () => {
  it('provee el catálogo con los permisos registrados y un contexto sin sesión', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthzModule.forRoot({
          permissions: [
            [
              {
                key: 'widgets:read',
                scope: 'tenant',
                description: 'Permiso sintético',
              },
            ],
          ],
        }),
      ],
    }).compile();

    const catalog = moduleRef.get(PermissionCatalog);
    expect(catalog.has('widgets:read')).toBe(true);
    expect(catalog.has('roles:read')).toBe(true);
    const provider = moduleRef.get<AuthorizationContextProvider>(
      AUTHORIZATION_CONTEXT_PROVIDER,
    );
    await expect(
      provider.getContext({ headers: { 'x-user-id': 'usuario-sintetico' } }),
    ).resolves.toBeNull();
    await moduleRef.close();
  });

  it('impide arrancar con un permiso inválido', () => {
    expect(() =>
      AuthzModule.forRoot({
        permissions: [
          [{ key: 'roles:read', scope: 'tenant', description: 'Repetido' }],
        ],
      }),
    ).toThrow(/clave duplicada/);
  });

  describe('un solo catálogo por aplicación', () => {
    const list = (
      key: string,
      scope: PermissionScope = 'tenant',
    ): PermissionDefinition[] => [
      { key, scope, description: 'Permiso sintético' },
    ];
    const compile = (...registrations: PermissionDefinition[][]) =>
      Test.createTestingModule({
        imports: registrations.map((permissions) =>
          AuthzModule.forRoot({ permissions: [permissions] }),
        ),
      }).compile();
    const repeated = /AuthzModule está registrado 2 veces/;

    it('un segundo forRoot con otros permisos impide arrancar', async () => {
      await expect(compile(list('aaa:read'), list('bbb:read'))).rejects.toThrow(
        repeated,
      );
    });

    it('la misma clave con otro scope en dos forRoot impide arrancar', async () => {
      await expect(
        compile(list('aaa:read'), list('aaa:read', 'company')),
      ).rejects.toThrow(repeated);
    });

    it('la misma clave con otro scope en un forRoot impide arrancar', () => {
      expect(() =>
        AuthzModule.forRoot({
          permissions: [list('aaa:read'), list('aaa:read', 'company')],
        }),
      ).toThrow(/clave duplicada/);
    });

    it('dos aplicaciones del mismo proceso no interfieren', async () => {
      const first = await compile(list('aaa:read'));
      const second = await compile(list('bbb:read'));
      expect(first.get(PermissionCatalog).has('bbb:read')).toBe(false);
      expect(second.get(PermissionCatalog).has('bbb:read')).toBe(true);
      await first.close();
      await second.close();
    });
  });
});
