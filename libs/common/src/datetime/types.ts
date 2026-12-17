declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

/** Instante absoluto: ISO-8601 UTC con `Z` y milisegundos (`2026-12-16T18:30:00.000Z`). */
export type Instant = Brand<string, 'Instant'>;
/** Fecha civil sin zona: `YYYY-MM-DD`. */
export type CivilDate = Brand<string, 'CivilDate'>;
/** Hora civil sin zona: `HH:mm` o `HH:mm:ss` (formato canónico de salida: `HH:mm:ss`). */
export type CivilTime = Brand<string, 'CivilTime'>;
/** Identificador IANA canónico (`America/Mexico_City`) o `UTC`. */
export type TimeZone = Brand<string, 'TimeZone'>;

/**
 * Cómo resolver una hora local que no existe (salto de horario de verano) o
 * que ocurre dos veces (regreso). Misma semántica que `Temporal`:
 * - `compatible`: en hueco avanza; en ambigüedad toma la primera ocurrencia.
 * - `earlier` / `later`: elige el instante anterior / posterior.
 * - `reject`: lanza `DateTimePolicyError`.
 */
export type Disambiguation = 'compatible' | 'earlier' | 'later' | 'reject';
