import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthzModule, PermissionsGuard } from '@app/authz';
import type { AuthzModuleOptions } from '@app/authz';
import { AuditSink } from './audit/audit-sink';
import { LogAuditSink } from './audit/log-audit-sink';
import { ListPermissionsUseCase } from './list-permissions.use-case';
import { PermissionsController } from './permissions.controller';
import { RoleGrantAuthorizer } from './role-grant.authorizer';

/** 05-rbac: roles, permisos y autorización contextual. */
@Module({})
export class RbacModule {
  /**
   * `permissions`: listas de permisos que registran los demás módulos. Ya
   * incluye `AuthzModule`: registrarlo aparte impide arrancar.
   */
  static forRoot(options: AuthzModuleOptions = {}): DynamicModule {
    return {
      module: RbacModule,
      imports: [AuthzModule.forRoot(options)],
      controllers: [PermissionsController],
      providers: [
        ListPermissionsUseCase,
        RoleGrantAuthorizer,
        // Solo log hasta que exista 12-audit.
        { provide: AuditSink, useClass: LogAuditSink },
        // Global: protege las rutas de todos los módulos de la aplicación.
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    };
  }
}
