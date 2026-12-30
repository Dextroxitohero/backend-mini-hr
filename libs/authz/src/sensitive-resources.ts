import { PLATFORM_RESOURCE_PREFIX } from './permission';

/**
 * Nombres médicos reservados (regla 3 de 05-rbac), en singular: ningún permiso
 * de plataforma puede apuntar a un recurso que contenga uno. Es la segunda
 * barrera, tras `PLATFORM_RESOURCES`.
 */
export const MEDICAL_RESOURCE_TERMS: readonly string[] = Object.freeze([
  // Español
  'perfil-salud',
  'examen-salud',
  'expediente',
  'expediente-medico',
  'paciente',
  'diagnostico',
  'medico',
  'medica',
  'incapacidad',
  // Inglés
  'health-profile',
  'health-exam',
  'health-record',
  'employee-health',
  'medical-record',
  'medical',
  'clinical',
  'patient',
  'diagnosis',
  'diagnoses',
  'disability',
  'disabilities',
  'incapacity',
  'incapacities',
]);

/**
 * Reservados solo como nombre completo: dentro de otro nombre pueden ser
 * técnicos (`platform-health-checks`).
 */
export const MEDICAL_RESOURCE_NAMES: readonly string[] = Object.freeze([
  'salud',
  'health',
]);

/** Cada palabra del término, en singular o plural y sin guiones. */
const toPattern = (term: string) =>
  term
    .split('-')
    .map((word) => `${word}(?:e?s)?`)
    .join('');

const TERM_PATTERN = new RegExp(
  `^(?:${MEDICAL_RESOURCE_TERMS.map(toPattern).join('|')})$`,
);
const NAME_PATTERN = new RegExp(
  `^(?:${MEDICAL_RESOURCE_NAMES.map(toPattern).join('|')})$`,
);

/**
 * `true` si el recurso es médico. Ignora mayúsculas, el prefijo de plataforma,
 * los guiones y el plural. Los términos se buscan en palabras completas
 * consecutivas: `platform-tenant-medicalrecords` lo es.
 */
export function isMedicalResource(resource: string): boolean {
  let name = resource.toLowerCase();
  while (name.startsWith(PLATFORM_RESOURCE_PREFIX)) {
    name = name.slice(PLATFORM_RESOURCE_PREFIX.length);
  }
  const words = name.split('-');
  return (
    NAME_PATTERN.test(words.join('')) ||
    words.some((_, start) =>
      words.some((_, end) =>
        TERM_PATTERN.test(words.slice(start, end + 1).join('')),
      ),
    )
  );
}
