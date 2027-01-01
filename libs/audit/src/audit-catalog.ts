/*
 * Vocabulario cerrado de auditoría (12-audit, regla 3). Solo se amplía editando
 * estas listas: nunca con texto libre ni desde la configuración.
 */

/** Tipos de recurso auditables. */
export const AUDIT_RESOURCE_TYPES = Object.freeze([
  'role',
  'role-assignment',
] as const);

export type AuditResourceType = (typeof AUDIT_RESOURCE_TYPES)[number];

/** `<recurso>.<verbo>` en presente; los subrecursos, con punto. */
export const AUDIT_ACTIONS = Object.freeze([
  'role.create',
  'role.update',
  'role.delete',
  'role.permissions.update',
  'role-assignment.create',
  'role-assignment.delete',
] as const);

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const isAuditAction = (value: unknown): value is AuditAction =>
  (AUDIT_ACTIONS as readonly unknown[]).includes(value);

export const isAuditResourceType = (
  value: unknown,
): value is AuditResourceType =>
  (AUDIT_RESOURCE_TYPES as readonly unknown[]).includes(value);
