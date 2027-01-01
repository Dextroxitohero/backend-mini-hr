import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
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
import { AssignRoleUseCase } from './assign-role.use-case';
import { ListRoleAssignmentsUseCase } from './list-role-assignments.use-case';
import { RevokeRoleUseCase } from './revoke-role.use-case';
import { parseAssignRole, parseMembershipId } from './role-assignment-input';
import {
  ROLE_ASSIGNMENT_LIST_SCHEMA,
  ROLE_ASSIGNMENT_SCHEMA,
  toRoleAssignmentResponse,
} from './role-assignment-response';
import type {
  RoleAssignmentListResponse,
  RoleAssignmentResponse,
} from './role-assignment-response';

/** Roles asignados a membresías del tenant (contracts/API.md §11.2). */
@Controller('role-assignments')
export class RoleAssignmentsController {
  constructor(
    private readonly listAssignments: ListRoleAssignmentsUseCase,
    private readonly assignRole: AssignRoleUseCase,
    private readonly revokeRole: RevokeRoleUseCase,
  ) {}

  @Get()
  @RequirePermissions('role-assignments:read')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Roles asignados a una membresía',
    description: 'Requiere `role-assignments:read`.',
  })
  @ApiQuery({
    name: 'membershipId',
    required: true,
    schema: { type: 'string' },
  })
  @ApiOkResponse({
    description: 'Todas sus asignaciones, sin paginar.',
    schema: ROLE_ASSIGNMENT_LIST_SCHEMA,
  })
  async list(
    @CurrentAuthorization() context: AuthorizationContext,
    @Query() query: Record<string, unknown>,
  ): Promise<RoleAssignmentListResponse> {
    const found = await this.listAssignments.execute(
      context,
      parseMembershipId(query),
    );
    return { items: found.map(toRoleAssignmentResponse) };
  }

  @Post()
  @RequirePermissions('role-assignments:create')
  @AuditDenied('role-assignment.create', 'role-assignment')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Asignar un rol a una membresía',
    description:
      'Requiere `role-assignments:create` y todos los permisos del rol.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['membershipId', 'roleId'],
      additionalProperties: false,
      properties: {
        membershipId: { type: 'string' },
        roleId: { type: 'string' },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'La asignación creada.',
    schema: ROLE_ASSIGNMENT_SCHEMA,
  })
  @ApiOkResponse({
    description: 'La membresía ya tenía el rol: la asignación existente.',
    schema: ROLE_ASSIGNMENT_SCHEMA,
  })
  async assign(
    @CurrentAuthorization() context: AuthorizationContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: { status(code: number): unknown },
  ): Promise<RoleAssignmentResponse> {
    const { assignment, created } = await this.assignRole.execute(
      context,
      parseAssignRole(body),
    );
    if (!created) response.status(HttpStatus.OK);
    return toRoleAssignmentResponse(assignment);
  }

  @Delete(':membershipId/:roleId')
  @RequirePermissions('role-assignments:delete')
  @AuditDenied(
    'role-assignment.delete',
    'role-assignment',
    ({ membershipId, roleId }) => `${membershipId}/${roleId}`,
  )
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Revocar un rol a una membresía',
    description: 'Requiere `role-assignments:delete`. Idempotente.',
  })
  @ApiNoContentResponse({ description: 'La membresía no tiene el rol.' })
  async revoke(
    @CurrentAuthorization() context: AuthorizationContext,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
    @Param('roleId', ResourceIdPipe) roleId: string,
  ): Promise<void> {
    await this.revokeRole.execute(context, membershipId, roleId);
  }
}
