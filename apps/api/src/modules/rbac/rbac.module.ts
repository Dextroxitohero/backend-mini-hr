import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditSink, LogAuditSink } from '@app/audit';
import { AuthzModule } from '@app/authz';
import type { AuthzModuleOptions } from '@app/authz';
import { AuditedPermissionsGuard } from './audited-permissions.guard';
import { ListPermissionsUseCase } from './list-permissions.use-case';
import { PermissionsController } from './permissions.controller';
import { RoleGrantAuthorizer } from './role-grant.authorizer';
import { AssignRoleUseCase } from './role-assignments/assign-role.use-case';
import { ListRoleAssignmentsUseCase } from './role-assignments/list-role-assignments.use-case';
import { RevokeRoleUseCase } from './role-assignments/revoke-role.use-case';
import {
  MembershipRepository,
  RoleAssignmentRepository,
} from './role-assignments/role-assignment.repository';
import { RoleAssignmentsController } from './role-assignments/role-assignments.controller';
import { UnavailableRoleGrantStore } from './role-assignments/unavailable-role-grant-store';
import { RoleGrantTransactions } from './role-grant.transactions';
import { ChangeRolePermissionsUseCase } from './roles/change-role-permissions.use-case';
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
      controllers: [
        PermissionsController,
        RolesController,
        RoleAssignmentsController,
      ],
      providers: [
        ListPermissionsUseCase,
        RoleGrantAuthorizer,
        ListRolesUseCase,
        GetRoleUseCase,
        CreateRoleUseCase,
        UpdateRoleUseCase,
        DeleteRoleUseCase,
        ChangeRolePermissionsUseCase,
        ListRoleAssignmentsUseCase,
        AssignRoleUseCase,
        RevokeRoleUseCase,
        // Sin persistencia hasta ADR-009: 503.
        { provide: RoleRepository, useClass: UnavailableRoleStore },
        { provide: RoleUsageRepository, useClass: UnavailableRoleStore },
        {
          provide: RoleGrantTransactions,
          useClass: UnavailableRoleGrantStore,
        },
        { provide: MembershipRepository, useClass: UnavailableRoleGrantStore },
        {
          provide: RoleAssignmentRepository,
          useClass: UnavailableRoleGrantStore,
        },
        // Solo log hasta que haya persistencia (ADR-009).
        { provide: AuditSink, useClass: LogAuditSink },
        // Global: protege las rutas de todos los módulos de la aplicación y
        // audita las denegaciones de las que llevan `@AuditDenied`.
        { provide: APP_GUARD, useClass: AuditedPermissionsGuard },
      ],
    };
  }
}
