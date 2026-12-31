import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import {
  CONTEXT_SCOPES,
  CurrentAuthorization,
  PERMISSION_SCOPES,
  RequirePermissions,
  RequireSession,
  toPublicAuthorizationContext,
} from '@app/authz';
import type {
  AuthorizationContext,
  Permission,
  PublicAuthorizationContext,
} from '@app/authz';
import { ListPermissionsUseCase } from './list-permissions.use-case';

@Controller('permissions')
export class PermissionsController {
  constructor(private readonly listPermissions: ListPermissionsUseCase) {}

  /** `GET /api/v1/permissions` (contracts/API.md §11.2), sin paginar. */
  @Get()
  @RequirePermissions({
    tenant: 'permissions:read',
    platform: 'platform-permissions:read',
  })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Permisos asignables en el ámbito activo',
    description:
      'Requiere `permissions:read` (tenant) o `platform-permissions:read` (plataforma).',
  })
  @ApiOkResponse({
    description: 'Catálogo del ámbito activo, ordenado por `key`.',
    schema: {
      type: 'object',
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['key', 'resource', 'action', 'scope', 'description'],
            properties: {
              key: { type: 'string', example: 'roles:read' },
              resource: { type: 'string', example: 'roles' },
              action: { type: 'string', example: 'read' },
              scope: { type: 'string', enum: [...PERMISSION_SCOPES] },
              description: { type: 'string', example: 'Ver roles del tenant' },
            },
          },
        },
      },
    },
  })
  list(@CurrentAuthorization() context: AuthorizationContext): {
    items: Permission[];
  } {
    return { items: this.listPermissions.execute(context) };
  }

  /**
   * `GET /api/v1/permissions/effective` (contracts/API.md §11.2): el contexto de
   * quien llama. Orienta a la UI; no sustituye la comprobación del backend.
   */
  @Get('effective')
  @RequireSession()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Contexto de autorización efectivo de la sesión',
    description: 'Requiere sesión; no exige ningún permiso.',
  })
  @ApiOkResponse({
    description: 'Ámbito activo, empresas, roles y permisos efectivos.',
    schema: {
      type: 'object',
      required: [
        'userId',
        'scope',
        'tenantId',
        'companyIds',
        'roles',
        'permissions',
      ],
      properties: {
        userId: { type: 'string' },
        scope: { type: 'string', enum: [...CONTEXT_SCOPES] },
        tenantId: {
          type: 'string',
          nullable: true,
          description: '`null` en plataforma.',
        },
        companyIds: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Empresas con alcance; `[]` si aplica a todo el tenant o no aplica.',
        },
        roles: {
          type: 'array',
          description: 'Roles activos que aportan permisos al contexto.',
          items: {
            type: 'object',
            required: ['id', 'name', 'type'],
            properties: {
              id: { type: 'string' },
              name: { type: 'string', example: 'Administrador' },
              type: { type: 'string', enum: ['system', 'custom'] },
            },
          },
        },
        permissions: {
          type: 'array',
          items: { type: 'string', example: 'roles:read' },
        },
      },
    },
  })
  effective(
    @CurrentAuthorization() context: AuthorizationContext,
  ): PublicAuthorizationContext {
    return toPublicAuthorizationContext(context);
  }
}
