import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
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

/**
 * Catálogo de permisos y contexto de autorización para toda la aplicación. Es
 * global y se registra una sola vez; ver `libs/authz/README.md`.
 */
@Module({})
export class AuthzModule {
  /** Lanza al arrancar si la aplicación registra el módulo más de una vez. */
  constructor(modules: ModulesContainer) {
    const registrations = [...modules.values()].filter(
      ({ metatype }) => metatype === AuthzModule,
    );
    if (registrations.length > 1) {
      throw new Error(
        `AuthzModule está registrado ${registrations.length} veces y solo se admite una: ` +
          'reúne todas las listas de permisos en un único forRoot({ permissions }) (libs/authz/README.md)',
      );
    }
  }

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
