/**
 * Clave con la que se comparan los nombres de rol dentro de un tenant
 * (contracts/API.md §11.4): sin espacios en los extremos y sin distinguir
 * mayúsculas. También iguala las dos formas Unicode de una letra con acento
 * («é» en uno o en dos caracteres). Los acentos sí distinguen: «Área» y «Area»
 * son nombres distintos.
 *
 * Se normaliza también después de pasar a minúsculas: «J̌» no tiene forma de un
 * solo carácter, pero su minúscula «ǰ» (U+01F0) sí.
 */
export const roleNameKey = (name: string): string =>
  name.trim().normalize('NFC').toLowerCase().normalize('NFC');
