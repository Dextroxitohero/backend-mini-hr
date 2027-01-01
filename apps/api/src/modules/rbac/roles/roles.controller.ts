import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { CurrentAuthorization, RequirePermissions } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import { AuditDenied } from '../audited-permissions.guard';
import { ResourceIdPipe } from '../resource-id.pipe';
import { ChangeRolePermissionsUseCase } from './change-role-permissions.use-case';
import { CreateRoleUseCase } from './create-role.use-case';
import { DeleteRoleUseCase } from './delete-role.use-case';
import { GetRoleUseCase } from './get-role.use-case';
import { ListRolesUseCase } from './list-roles.use-case';
import { ROLE_SORTS } from './role-cursor';
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  ROLE_DESCRIPTION_MAX_LENGTH,
  ROLE_NAME_MAX_LENGTH,
  ROLE_TYPES,
  parseCreateRole,
  parseListRoles,
  parseRolePermissions,
  parseUpdateRole,
} from './role-input';
import {
  ROLE_DETAIL_SCHEMA,
  ROLE_PAGE_SCHEMA,
  toRoleDetailResponse,
  toRolePageResponse,
} from './role-response';
import type { RoleDetailResponse, RolePageResponse } from './role-response';
import { UpdateRoleUseCase } from './update-role.use-case';

const READ_PERMISSIONS = {
  tenant: 'roles:read',
  platform: 'platform-roles:read',
} as const;

const roleIdOf = ({ roleId }: Readonly<Record<string, string>>) => roleId;

const NAME_SCHEMA = {
  type: 'string',
  minLength: 1,
  maxLength: ROLE_NAME_MAX_LENGTH,
  description:
    'Único en el tenant, sin distinguir mayúsculas. Sin caracteres de control.',
} as const;
const DESCRIPTION_SCHEMA = {
  type: 'string',
  nullable: true,
  maxLength: ROLE_DESCRIPTION_MAX_LENGTH,
  description:
    'Admite varias líneas y tabuladores, no otros caracteres de control.',
} as const;

/** Roles (contracts/API.md §11.2). Los de plataforma son de solo lectura. */
@Controller('roles')
export class RolesController {
  constructor(
    private readonly listRoles: ListRolesUseCase,
    private readonly getRole: GetRoleUseCase,
    private readonly createRole: CreateRoleUseCase,
    private readonly updateRole: UpdateRoleUseCase,
    private readonly deleteRole: DeleteRoleUseCase,
    private readonly changePermissions: ChangeRolePermissionsUseCase,
  ) {}

  @Get()
  @RequirePermissions(READ_PERMISSIONS)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Roles del ámbito activo',
    description:
      'Requiere `roles:read` (tenant) o `platform-roles:read` (plataforma).',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_PAGE_LIMIT,
      default: DEFAULT_PAGE_LIMIT,
    },
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description:
      '`page.nextCursor` de la página anterior, con el mismo `sort`.',
    schema: { type: 'string' },
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    schema: { type: 'string', enum: [...ROLE_SORTS], default: 'name' },
  })
  @ApiQuery({
    name: 'type',
    required: false,
    schema: { type: 'string', enum: [...ROLE_TYPES] },
  })
  @ApiOkResponse({
    description: 'Página de roles, sin sus permisos.',
    schema: ROLE_PAGE_SCHEMA,
  })
  async list(
    @CurrentAuthorization() context: AuthorizationContext,
    @Query() query: Record<string, unknown>,
  ): Promise<RolePageResponse> {
    const input = parseListRoles(query);
    const page = await this.listRoles.execute(context, input);
    return toRolePageResponse(page, input.limit);
  }

  @Get(':roleId')
  @RequirePermissions(READ_PERMISSIONS)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Un rol con sus permisos',
    description:
      'Requiere `roles:read` (tenant) o `platform-roles:read` (plataforma).',
  })
  @ApiOkResponse({ description: 'El rol.', schema: ROLE_DETAIL_SCHEMA })
  async get(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('roleId', ResourceIdPipe) roleId: string,
  ): Promise<RoleDetailResponse> {
    return toRoleDetailResponse(await this.getRole.execute(context, roleId));
  }

  @Post()
  @RequirePermissions('roles:create')
  @AuditDenied('role.create', 'role')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Crear un rol personalizado',
    description: 'Requiere `roles:create`.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name'],
      additionalProperties: false,
      properties: {
        name: NAME_SCHEMA,
        description: DESCRIPTION_SCHEMA,
        permissionKeys: {
          type: 'array',
          items: { type: 'string', example: 'roles:read' },
          description: 'Solo permisos que tenga quien crea el rol.',
        },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'El rol creado.',
    schema: ROLE_DETAIL_SCHEMA,
  })
  async create(
    @CurrentAuthorization() context: AuthorizationContext,
    @Body() body: unknown,
  ): Promise<RoleDetailResponse> {
    return toRoleDetailResponse(
      await this.createRole.execute(context, parseCreateRole(body)),
    );
  }

  @Patch(':roleId')
  @RequirePermissions('roles:update')
  @AuditDenied('role.update', 'role', roleIdOf)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Cambiar el nombre o la descripción de un rol personalizado',
    description: 'Requiere `roles:update`.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { name: NAME_SCHEMA, description: DESCRIPTION_SCHEMA },
    },
  })
  @ApiOkResponse({
    description: 'El rol actualizado.',
    schema: ROLE_DETAIL_SCHEMA,
  })
  async update(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('roleId', ResourceIdPipe) roleId: string,
    @Body() body: unknown,
  ): Promise<RoleDetailResponse> {
    return toRoleDetailResponse(
      await this.updateRole.execute(context, roleId, parseUpdateRole(body)),
    );
  }

  @Put(':roleId/permissions')
  @RequirePermissions('roles:update')
  @AuditDenied('role.permissions.update', 'role', roleIdOf)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Sustituir los permisos de un rol personalizado',
    description: 'Requiere `roles:update`. Reemplazo total, idempotente.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['permissionKeys'],
      additionalProperties: false,
      properties: {
        permissionKeys: {
          type: 'array',
          items: { type: 'string', example: 'roles:read' },
          description:
            'Conjunto completo. Solo se añaden permisos que tenga quien lo cambia.',
        },
      },
    },
  })
  @ApiOkResponse({
    description: 'El rol con sus permisos nuevos.',
    schema: ROLE_DETAIL_SCHEMA,
  })
  async replacePermissions(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('roleId', ResourceIdPipe) roleId: string,
    @Body() body: unknown,
  ): Promise<RoleDetailResponse> {
    return toRoleDetailResponse(
      await this.changePermissions.execute(
        context,
        roleId,
        parseRolePermissions(body),
      ),
    );
  }

  @Delete(':roleId')
  @RequirePermissions('roles:delete')
  @AuditDenied('role.delete', 'role', roleIdOf)
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Eliminar un rol personalizado sin asignaciones',
    description: 'Requiere `roles:delete`.',
  })
  @ApiNoContentResponse({ description: 'Eliminado.' })
  async delete(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('roleId', ResourceIdPipe) roleId: string,
  ): Promise<void> {
    await this.deleteRole.execute(context, roleId);
  }
}
