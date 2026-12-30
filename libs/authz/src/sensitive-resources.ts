import { PLATFORM_RESOURCE_PREFIX } from './permission';

/**
 * Términos reservados de expedientes médicos (regla 3 de 05-rbac): ningún
 * permiso de plataforma puede apuntar a un recurso que los contenga. El módulo
 * que cree un recurso médico con otro nombre debe añadir aquí su término.
 */
export const MEDICAL_RESOURCE_TERMS: readonly string[] = [
  'medical',
  'clinical',
  'health-record',
  'health-records',
  'patient',
  'patients',
  'diagnosis',
  'diagnoses',
  'disability',
  'disabilities',
  'incapacity',
  'incapacities',
  'medico',
  'medicos',
  'medica',
  'medicas',
  'incapacidad',
  'incapacidades',
];

/**
 * `true` si el recurso contiene un término médico como palabra completa, con o
 * sin prefijo de plataforma (`platform-tenant-medical-records`).
 */
export function isMedicalResource(resource: string): boolean {
  const name = resource.startsWith(PLATFORM_RESOURCE_PREFIX)
    ? resource.slice(PLATFORM_RESOURCE_PREFIX.length)
    : resource;
  return MEDICAL_RESOURCE_TERMS.some((term) =>
    `-${name}-`.includes(`-${term}-`),
  );
}
