import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import {
  CurrentAuthorization,
  PERMISSION_SCOPES,
  RequirePermissions,
} from '@app/authz';
import type { AuthorizationContext, Permission } from '@app/authz';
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
}
