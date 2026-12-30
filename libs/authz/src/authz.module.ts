import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { AccessPolicy } from './access-policy';
import {
  AUTHORIZATION_CONTEXT_PROVIDER,
  AuthorizationIdentityProvider,
  NoSessionAuthorizationIdentityProvider,
} from './authorization-context';
import type { PermissionDefinition } from './permission';
import {
  PermissionCatalog,
  createPermissionCatalog,
} from './permission-catalog';
import { PermissionEvaluator } from './permission-evaluator';
import { RoleBasedAuthorizationContextProvider } from './role-based-context.provider';
import {
  RoleAssignmentReadRepository,
  RoleReadRepository,
  UnavailableRoleRepository,
} from './role-read.repositories';
import { RouteAccessValidator } from './route-access.validator';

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
  /** Lanza al arrancar si la aplicación tiene más de un catálogo. */
  constructor(modules: ModulesContainer) {
    const all = [...modules.values()];
    const registrations = all.filter(
      ({ metatype }) =>
        metatype === AuthzModule || metatype.prototype instanceof AuthzModule,
    );
    if (registrations.length > 1) {
      throw new Error(
        `AuthzModule está registrado ${registrations.length} veces y solo se admite una: ` +
          'reúne todas las listas de permisos en un único forRoot({ permissions }) (libs/authz/README.md)',
      );
    }
    const others = all.filter(
      (module) =>
        !registrations.includes(module) &&
        module.providers.has(PermissionCatalog),
    );
    if (others.length > 0) {
      throw new Error(
        'Solo AuthzModule puede proveer PermissionCatalog (libs/authz/README.md); ' +
          `también lo hace: ${others.map(({ name }) => name).join(', ')}`,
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
          useClass: RoleBasedAuthorizationContextProvider,
        },
        // Sin sesión hasta ADR-004: 401.
        {
          provide: AuthorizationIdentityProvider,
          useClass: NoSessionAuthorizationIdentityProvider,
        },
        // Sin persistencia hasta ADR-005: 503.
        { provide: RoleReadRepository, useClass: UnavailableRoleRepository },
        {
          provide: RoleAssignmentReadRepository,
          useClass: UnavailableRoleRepository,
        },
        AccessPolicy,
        { provide: PermissionEvaluator, useExisting: AccessPolicy },
        RouteAccessValidator,
      ],
      exports: [
        PermissionCatalog,
        AccessPolicy,
        AUTHORIZATION_CONTEXT_PROVIDER,
        PermissionEvaluator,
      ],
    };
  }
}
