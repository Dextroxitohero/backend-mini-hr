import type { SchemaObject } from '@nestjs/swagger';
import { formatInstant } from '@app/common';
import { MAX_PAGE_LIMIT, ROLE_TYPES } from './role-input';
import type { RolePage } from './list-roles.use-case';
import type { RoleDetail, RoleSummary } from './role.repository';

/** `Role` del contrato (contracts/API.md §11.1), sin `permissionKeys`. */
export interface RoleResponse {
  readonly id: string;
  readonly name: string;
  /** Ausente si el rol no tiene descripción. */
  readonly description?: string;
  readonly type: RoleSummary['type'];
  readonly scope: RoleSummary['scope'];
  readonly tenantId: string | null;
  readonly permissionCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RoleDetailResponse extends RoleResponse {
  readonly permissionKeys: readonly string[];
}

export interface RolePageResponse {
  readonly items: readonly RoleResponse[];
  readonly page: {
    readonly limit: number;
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  };
}

/** Copia los campos uno a uno: nada más de lo guardado sale en la respuesta. */
export const toRoleResponse = (role: RoleSummary): RoleResponse => ({
  id: role.id,
  name: role.name,
  ...(role.description !== null && { description: role.description }),
  type: role.type,
  scope: role.scope,
  tenantId: role.tenantId,
  permissionCount: role.permissionCount,
  createdAt: formatInstant(role.createdAt),
  updatedAt: formatInstant(role.updatedAt),
});

export const toRoleDetailResponse = (role: RoleDetail): RoleDetailResponse => ({
  ...toRoleResponse({ ...role, permissionCount: role.permissionKeys.length }),
  permissionKeys: role.permissionKeys,
});

export const toRolePageResponse = (
  { items, nextCursor }: RolePage,
  limit: number,
): RolePageResponse => ({
  items: items.map(toRoleResponse),
  page: { limit, nextCursor, hasMore: nextCursor !== null },
});

const roleProperties: Record<string, SchemaObject> = {
  id: { type: 'string' },
  name: { type: 'string', example: 'Supervisor de sede' },
  description: { type: 'string', description: 'Ausente si no tiene.' },
  type: { type: 'string', enum: [...ROLE_TYPES] },
  scope: { type: 'string', enum: ['platform', 'tenant'] },
  tenantId: {
    type: 'string',
    nullable: true,
    description: '`null` en roles de plataforma.',
  },
  permissionCount: { type: 'integer', minimum: 0 },
  createdAt: { type: 'string', format: 'date-time' },
  updatedAt: { type: 'string', format: 'date-time' },
};

const requiredRoleProperties = Object.keys(roleProperties).filter(
  (key) => key !== 'description',
);

/** Esquemas OpenAPI de las respuestas. */
const ROLE_SCHEMA: SchemaObject = {
  type: 'object',
  required: requiredRoleProperties,
  properties: roleProperties,
};

export const ROLE_DETAIL_SCHEMA: SchemaObject = {
  type: 'object',
  required: [...requiredRoleProperties, 'permissionKeys'],
  properties: {
    ...roleProperties,
    permissionKeys: {
      type: 'array',
      items: { type: 'string', example: 'roles:read' },
    },
  },
};

export const ROLE_PAGE_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['items', 'page'],
  properties: {
    items: { type: 'array', items: ROLE_SCHEMA },
    page: {
      type: 'object',
      required: ['limit', 'nextCursor', 'hasMore'],
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: MAX_PAGE_LIMIT },
        nextCursor: { type: 'string', nullable: true },
        hasMore: { type: 'boolean' },
      },
    },
  },
};
