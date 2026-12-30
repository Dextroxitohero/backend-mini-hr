import { Module } from '@nestjs/common';
import type { ModuleMetadata } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  AuthzModule,
  PermissionCatalog,
  createPermissionCatalog,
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

    describe('N-1: un catálogo creado fuera de AuthzModule.forRoot', () => {
      @Module({})
      class AuthzSubclass extends AuthzModule {}
      @Module({
        providers: [
          { provide: PermissionCatalog, useValue: createPermissionCatalog() },
        ],
        exports: [PermissionCatalog],
      })
      class OwnCatalogModule {}
      @Module({ imports: [OwnCatalogModule] })
      class NestedModule {}

      const start = (...imports: NonNullable<ModuleMetadata['imports']>) =>
        Test.createTestingModule({ imports }).compile();
      const subclass = () => ({
        ...AuthzModule.forRoot({ permissions: [list('bbb:read')] }),
        module: AuthzSubclass,
      });

      it('una subclase junto a AuthzModule impide arrancar', async () => {
        await expect(start(AuthzModule.forRoot(), subclass())).rejects.toThrow(
          repeated,
        );
        await expect(start(subclass(), AuthzModule.forRoot())).rejects.toThrow(
          repeated,
        );
      });

      it.each([
        ['directo', OwnCatalogModule],
        ['anidado', NestedModule],
      ])(
        'un módulo que provee PermissionCatalog impide arrancar: %s',
        async (_label, module) => {
          const message =
            /Solo AuthzModule puede proveer PermissionCatalog.*: OwnCatalogModule/;
          await expect(start(AuthzModule.forRoot(), module)).rejects.toThrow(
            message,
          );
          await expect(start(module, AuthzModule.forRoot())).rejects.toThrow(
            message,
          );
        },
      );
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
