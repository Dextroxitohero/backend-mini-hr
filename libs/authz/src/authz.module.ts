import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  NoSessionAuthorizationContextProvider,
} from './authorization-context';
import type { PermissionDefinition } from './permission';
import {
  PermissionCatalog,
  createPermissionCatalog,
} from './permission-catalog';

export interface AuthzModuleOptions {
  /** Listas de permisos de otros módulos; las de 05-rbac ya van incluidas. */
  readonly permissions?: readonly (readonly PermissionDefinition[])[];
}

/** Catálogo de permisos y contexto de autorización para toda la aplicación. */
@Module({})
export class AuthzModule {
  /** Lanza al arrancar si algún permiso registrado es inválido. */
  static forRoot(options: AuthzModuleOptions = {}): DynamicModule {
    return {
      module: AuthzModule,
      global: true,
      providers: [
        {
          provide: PermissionCatalog,
          useValue: createPermissionCatalog(options.permissions),
        },
        {
          provide: AUTHORIZATION_CONTEXT_PROVIDER,
          useClass: NoSessionAuthorizationContextProvider,
        },
      ],
      exports: [PermissionCatalog, AUTHORIZATION_CONTEXT_PROVIDER],
    };
  }
}
