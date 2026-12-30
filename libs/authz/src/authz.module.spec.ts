import { Test } from '@nestjs/testing';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  AuthzModule,
  PermissionCatalog,
} from './index';
import type { AuthorizationContextProvider } from './index';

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
});
