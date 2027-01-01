import { isMedicalResource } from './sensitive-resources';

/**
 * Lista cerrada de recursos de plataforma. Añadir uno exige revisar la regla 3
 * (ADR-008, spec 05-rbac): la plataforma no accede a expedientes médicos ni a
 * datos sensibles de los tenants.
 *
 * `platform-audit` solo alcanza eventos con `tenantId = null`, nunca los de un
 * tenant (12-audit, regla 6; contracts/API.md §13.4).
 */
export const PLATFORM_RESOURCES: readonly string[] = Object.freeze([
  'platform-roles',
  'platform-permissions',
  'platform-audit',
]);

/**
 * Motivo por el que un recurso no puede ser de plataforma, o `undefined` si
 * puede. Un recurso médico se rechaza aunque esté en `allowed`.
 */
export function platformResourceRejection(
  resource: string,
  allowed: readonly string[] = PLATFORM_RESOURCES,
): string | undefined {
  if (isMedicalResource(resource)) {
    return 'la plataforma no accede a expedientes médicos (05-rbac, regla 3)';
  }
  if (!allowed.includes(resource)) {
    return (
      `el recurso "${resource}" no está en PLATFORM_RESOURCES; ` +
      'añadirlo exige una revisión de la regla 3 (ADR-008 y spec 05-rbac)'
    );
  }
  return undefined;
}
