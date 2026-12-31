import type { SchemaObject } from '@nestjs/swagger';
import { formatInstant } from '@app/common';
import type { RoleAssignment } from './role-assignment.repository';

/** `RoleAssignment` del contrato (contracts/API.md §11.1). */
export interface RoleAssignmentResponse {
  readonly membershipId: string;
  readonly roleId: string;
  readonly assignedAt: string;
  readonly assignedBy: string;
}

export interface RoleAssignmentListResponse {
  readonly items: readonly RoleAssignmentResponse[];
}

/** Copia los campos uno a uno: nada más de lo guardado sale en la respuesta. */
export const toRoleAssignmentResponse = (
  assignment: RoleAssignment,
): RoleAssignmentResponse => ({
  membershipId: assignment.membershipId,
  roleId: assignment.roleId,
  assignedAt: formatInstant(assignment.assignedAt),
  assignedBy: assignment.assignedBy,
});

/** Esquemas OpenAPI de las respuestas. */
export const ROLE_ASSIGNMENT_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['membershipId', 'roleId', 'assignedAt', 'assignedBy'],
  properties: {
    membershipId: { type: 'string' },
    roleId: { type: 'string' },
    assignedAt: { type: 'string', format: 'date-time' },
    assignedBy: { type: 'string', description: 'Usuario que lo asignó.' },
  },
};

export const ROLE_ASSIGNMENT_LIST_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['items'],
  properties: { items: { type: 'array', items: ROLE_ASSIGNMENT_SCHEMA } },
};
