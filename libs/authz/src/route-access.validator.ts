import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { MetadataScanner, ModulesContainer } from '@nestjs/core';
import { CONTEXT_SCOPES, permissionScopesIn } from './has-permissions';
import { PermissionCatalog } from './permission-catalog';
import { getRouteAccess } from './route-access';
import type { PermissionAlternative } from './route-access';

/**
 * Impide arrancar si un `@RequirePermissions` usa un permiso que no está en el
 * catálogo o que ningún contexto podría cumplir.
 */
@Injectable()
export class RouteAccessValidator implements OnModuleInit {
  constructor(
    private readonly modules: ModulesContainer,
    private readonly catalog: PermissionCatalog,
  ) {}

  onModuleInit(): void {
    const scanner = new MetadataScanner();
    for (const { controllers } of this.modules.values()) {
      for (const { metatype } of controllers.values()) {
        const prototype = metatype?.prototype as
          Record<string, object> | undefined;
        if (!metatype || !prototype) continue;
        for (const name of scanner.getAllMethodNames(prototype)) {
          const access = getRouteAccess(prototype[name]);
          if (access?.kind !== 'permissions') continue;
          for (const alternative of access.alternatives) {
            const problem = this.problemOf(alternative);
            if (problem) {
              throw new Error(
                `@RequirePermissions inválido en ${metatype.name}.${name}: ${problem}`,
              );
            }
          }
        }
      }
    }
  }

  private problemOf({
    scope,
    permissions,
  }: PermissionAlternative): string | undefined {
    const unknown = permissions.filter((key) => !this.catalog.has(key));
    if (unknown.length > 0) {
      return `no están en el catálogo: ${unknown.join(', ')}`;
    }
    const reachable = (scope ? [scope] : CONTEXT_SCOPES).some((context) => {
      const valid = new Set(
        this.catalog.list(permissionScopesIn(context)).map(({ key }) => key),
      );
      return permissions.every((key) => valid.has(key));
    });
    if (reachable) return undefined;
    const context = scope ? `un contexto ${scope} no` : 'ningún contexto';
    return `${context} puede cumplir: ${permissions.join(', ')}`;
  }
}
