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
import { CreateRoleUseCase } from './roles/create-role.use-case';
import { DeleteRoleUseCase } from './roles/delete-role.use-case';
import { GetRoleUseCase } from './roles/get-role.use-case';
import { ListRolesUseCase } from './roles/list-roles.use-case';
import { RoleRepository, RoleUsageRepository } from './roles/role.repository';
import { RolesController } from './roles/roles.controller';
import { UnavailableRoleStore } from './roles/unavailable-role-store';
import { UpdateRoleUseCase } from './roles/update-role.use-case';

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
      controllers: [PermissionsController, RolesController],
      providers: [
        ListPermissionsUseCase,
        RoleGrantAuthorizer,
        ListRolesUseCase,
        GetRoleUseCase,
        CreateRoleUseCase,
        UpdateRoleUseCase,
        DeleteRoleUseCase,
        // Sin persistencia hasta ADR-009: 503.
        { provide: RoleRepository, useClass: UnavailableRoleStore },
        { provide: RoleUsageRepository, useClass: UnavailableRoleStore },
        // Solo log hasta que exista 12-audit.
        { provide: AuditSink, useClass: LogAuditSink },
        // Global: protege las rutas de todos los módulos de la aplicación.
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    };
  }
}
