import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { AuthzModule } from '@app/authz';
import type { AuthzModuleOptions } from '@app/authz';
import { ListPermissionsUseCase } from './list-permissions.use-case';
import { PermissionsController } from './permissions.controller';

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
      providers: [ListPermissionsUseCase],
    };
  }
}
