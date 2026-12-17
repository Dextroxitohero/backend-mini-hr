# Política de fechas, horas y zonas horarias (BE-01-013)

Fuente: `checador/contracts/API.md` §7 (borrador v0). Implementación: `libs/common/src/datetime`
(alias `@app/common`). Si el contrato cambia al aprobarse (X-P0-01), esta política y la librería
se actualizan juntas.

## Tipos de valor

| Concepto | Formato | Tipo TS | Validación | Ejemplos de uso |
|---|---|---|---|---|
| Instante | ISO-8601 UTC con `Z` y milisegundos: `2026-12-16T18:30:00.000Z` | `Instant` | `parseInstant` | marcajes, creación, expiración, auditoría |
| Fecha civil | `YYYY-MM-DD`, sin zona | `CivilDate` | `parseCivilDate` | fecha de ingreso, `fecha_jornada`, festivos |
| Hora civil | `HH:mm` o `HH:mm:ss`, sin zona (salida canónica `HH:mm:ss`) | `CivilTime` | `parseCivilTime` | horarios de turno |
| Zona horaria | identificador IANA canónico o `UTC` | `TimeZone` | `parseTimeZone` | sede, jornada, tenant |

Los tipos son strings "marcados" (*branded*): solo se obtienen pasando por su función `parse*`,
así que un `CivilDate` no puede usarse donde se espera un `Instant` sin que falle el typecheck.

## Reglas

1. **Servidores en UTC.** El código nunca depende de la zona del host: toda conversión usa
   `Intl` con `timeZone` explícita y getters UTC de `Date`. No usar `getHours()`, `getDate()`,
   `toLocaleString()` sin `timeZone`, ni `new Date('YYYY-MM-DD HH:mm')` (se interpreta en la zona
   del host). La variable `TZ`, si se define, debe ser `UTC` (`libs/config`).
2. **Instantes de entrada** solo con sufijo `Z`. Se rechazan offsets (`-06:00`, `+00:00`),
   valores sin zona, epoch numérico y fechas irreales (`2026-02-29`).
3. **Fechas y horas civiles no tienen zona.** Una fecha civil no se convierte a instante sin una
   zona IANA explícita (`toInstant(date, time, timeZone)`).
4. **Zonas solo IANA canónicas** según el ICU de Node (`Intl.supportedValuesOf('timeZone')`), más
   `UTC`. Se rechazan abreviaturas (`CST`), offsets (`+06:00`, `Etc/GMT+6`), alias
   (`US/Pacific`, `Mexico/General`) y mayúsculas distintas.
5. **La fecha civil de un evento depende de su zona.** `civilDateAt(instant, timeZone)`: un
   marcaje a `2026-12-17T03:30:00Z` corresponde a la jornada `2026-12-16` en
   `America/Mexico_City`.
6. **Cambios de horario (DST).** Ciudad de México no tiene horario de verano desde 2022, pero
   zonas como `America/Tijuana` sí. Una hora local que no existe (hueco) o que ocurre dos veces
   (repetición) se resuelve con `disambiguation`, igual que en `Temporal`:
   - `compatible` (default): en hueco avanza (02:30 → 03:30); en repetición toma la primera.
   - `earlier` / `later`: el instante anterior / posterior.
   - `reject`: lanza `NONEXISTENT_LOCAL_TIME` o `AMBIGUOUS_LOCAL_TIME`.
   Los módulos de horarios y asistencia (17, 18) deben decidir explícitamente qué opción usan.
7. **Aritmética de calendario** sobre fechas civiles (`addDays`), nunca sumando 24 h a un instante
   para "cambiar de día".
8. **Respuestas con significado local** incluyen `timeZone` junto a los instantes UTC para que el
   frontend los presente (FE-01-009).

## Errores

Las funciones lanzan `DateTimePolicyError` con `code`: `INVALID_INSTANT`, `INVALID_CIVIL_DATE`,
`INVALID_CIVIL_TIME`, `INVALID_TIME_ZONE`, `NONEXISTENT_LOCAL_TIME`, `AMBIGUOUS_LOCAL_TIME`. El
mensaje describe la regla y no repite el valor recibido. El mapeo al envelope de error del
contrato (validación → 4xx) corresponde a BE-01-004.

## Riesgos

- La base de datos de zonas viene del ICU de Node: una actualización de Node puede cambiar
  reglas de una zona o la lista de identificadores canónicos. Fijar la versión de Node (`.nvmrc`)
  y revisar las notas de ICU al actualizar.
- Los datos guardados deben almacenar el instante UTC **y** la zona/fecha civil cuando tengan
  significado local (p. ej. `fecha_jornada`), para no recalcular con reglas de zona distintas.
  Las columnas concretas dependen del DBML (ADR-005).
