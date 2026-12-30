import { Controller, Get, Header, Inject, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import type { Request } from 'express';
import { AUTHORIZATION_CONTEXT_PROVIDER, PERMISSION_SCOPES } from '@app/authz';
import type { AuthorizationContextProvider, Permission } from '@app/authz';
import { ListPermissionsUseCase } from './list-permissions.use-case';

@Controller('permissions')
export class PermissionsController {
  constructor(
    @Inject(AUTHORIZATION_CONTEXT_PROVIDER)
    private readonly contextProvider: AuthorizationContextProvider,
    private readonly listPermissions: ListPermissionsUseCase,
  ) {}

  /** `GET /api/v1/permissions` (contracts/API.md §11.2), sin paginar. */
  @Get()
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
  async list(@Req() request: Request): Promise<{ items: Permission[] }> {
    const context = await this.contextProvider.getContext(request);
    return { items: this.listPermissions.execute(context) };
  }
}
