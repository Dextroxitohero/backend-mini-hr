/**
 * Clave con la que se comparan los nombres de rol dentro de un tenant
 * (contracts/API.md §11.4): sin espacios en los extremos y sin distinguir
 * mayúsculas. También iguala las dos formas Unicode de una letra con acento
 * («é» en uno o en dos caracteres). Los acentos sí distinguen: «Área» y «Area»
 * son nombres distintos.
 */
export const roleNameKey = (name: string): string =>
  name.trim().normalize('NFC').toLowerCase();
