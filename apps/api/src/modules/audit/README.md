# 12-audit (API)

Búsqueda, detalle y exportación de eventos de auditoría (contracts/API.md §13, BE-12-006). El evento, el catálogo y los puertos están en `@app/audit` (`libs/audit/README.md`).

**En runtime, una petición válida con sesión y permiso responde `503`** hasta que haya persistencia (ADR-009): `UnavailableAuditRepository`. Hoy ninguna llega ahí: sin auth (ADR-004), el guard responde antes `401`. El adaptador en memoria es solo para Jest.

## Permisos

| Ruta                                                | Tenant         | Plataforma              |
| --------------------------------------------------- | -------------- | ----------------------- |
| `GET /audit-events` y `GET /audit-events/{eventId}` | `audit:read`   | `platform-audit:read`   |
| `GET /audit-events/export`                          | `audit:export` | `platform-audit:export` |

`audit:read` ya estaba en `RBAC_PERMISSIONS`; los otros tres están en `audit.permissions.ts` y se registran en `ApiModule`. Un contexto `self` recibe `403`.

## Ámbito (12-audit, regla 6)

`auditScopeOf` lo calcula solo con el contexto del servidor:

- **Tenant:** los eventos de su tenant.
- **Membresía restringida a empresas:** solo los que llevan una de sus empresas en `companyId`; no los que no llevan ninguna.
- **Plataforma:** solo los que tienen `tenantId = null`. Nunca los de un tenant.

Hay dos barreras: el repositorio filtra por ámbito y `AccessPolicy` comprueba cada evento antes de responder. Un solo evento ajeno anula la respuesta entera con `404`.

## Orden de las comprobaciones

| Paso | Respuesta                                                          |
| ---- | ------------------------------------------------------------------ |
| 1    | Sesión `401`; permiso `403`                                        |
| 2    | Consulta inválida `400`, con todos los errores. Id imposible `404` |
| 3    | Lectura: `503` sin persistencia                                    |
| 4    | Detalle que no existe o está fuera del ámbito: `404`               |
| 5    | Exportación de más de 10 000 eventos: `422 AUDIT_EXPORT_TOO_LARGE` |

## Consulta

- **Fechas:** instantes en UTC con `Z` (`docs/datetime-policy.md`); un desfase `±HH:mm` es `invalid`. `from` se incluye y `to` no.
- **Rango por defecto:** `to` es ahora y `from`, 30 días antes de `to`.
- **Errores de rango**, siempre en `from`: `invalid` si no es anterior a `to`; `out_of_range` si pasa de 366 días.
- **Cursor:** lleva el orden, el fin del rango y la posición. El fin evita que el rango por defecto se mueva entre páginas; un `to` explícito manda sobre él. No está firmado: el ámbito nunca sale de él, así que uno ajeno o inventado solo cambia desde dónde se lee.

## Exportación

- **Evento:** `audit-export.create`, con los nombres de los filtros que envió el cliente (`sort` no es un filtro). No lleva valores ni número de filas. Se emite antes de entregar el archivo, y no con `400`, `422` ni `503`, porque no se exportó nada.
- **Empresas:** el evento no lleva `companyId`, así que quien exporta con una membresía restringida no lo ve; sí quien ve todo el tenant.
- **CSV:** primero se neutralizan las fórmulas con `'` y después se entrecomilla (RFC 4180). Se neutraliza el inicio de la celda y el de cada tramo tras `;`: una hoja de cálculo con ese separador de listas parte ahí la celda. Unas comillas dobles delante del carácter no protegen (`x;"=1+1;y` se evaluaría), así que el `'` va antes de ellas.
- **Cabeceras:** `Content-Type` y `Content-Disposition` salen de `StreamableFile`, no de `@Header`: si no, un error saldría como un CSV adjunto.
- **Memoria:** las filas se cargan de una vez, hasta 10 001.

## Al añadir la persistencia

- El adaptador debe aplicar el ámbito en la consulta y ordenar por `occurredAt` e `id`, con precisión de milisegundos.
- `eventId` y el id del cursor son opacos: si la columna es `uuid`, uno con otro formato tiene que dar «no encontrado» o una página, no un error de PostgreSQL.

## Mutaciones comprobadas (BE-12-006)

Son 41. Cada cambio, aplicado por separado, hace fallar al menos un test de este módulo, de `libs/audit` o de `permission-catalog.spec.ts`:

- **Ámbito** (6): empresas como todo el tenant; plataforma como tenant; quitar la segunda barrera en la lista, el detalle o la exportación; `findById` sin ámbito.
- **Permisos** (4): exportar con el de lectura, en la ruta o en la barrera; ámbito de `audit:export`; `platform-audit` fuera de la lista cerrada.
- **Consulta** (9): los dos límites del rango; 367 días; 31 por defecto; aceptar un desfase; `resourceId` de 128; `limit` de 101; orden invertido; id de ruta sin validar.
- **Páginas y cursor** (6): no pedir uno de más; anunciar otra página tras una llena; ignorar el cursor; aceptarlo con otro `sort`; no validar su id; no fijar el fin del rango.
- **Exportación** (8): 10 001 filas; truncar en vez de `422`; no auditar; actor `user` en plataforma; valores en `changes`; `sort` como filtro; orden fijo; ruta detrás de `:eventId`.
- **CSV** (4): sin BOM; sin escape; sin el de TAB; comillas sin duplicar.
- **Respuesta, runtime y catálogo** (4): devolver lo guardado entero; `reason` en los éxitos; lista vacía en vez de `503`; falta `audit-export.create`.

**BE-12-009** añade 12: la segunda barrera solo sobre el primer evento, o sin el que va de más, en la lista y en la exportación; el límite de 366 días o `from` < `to` sin comprobar con cursor; empresas como todo el tenant; truncar a 10 000 filas; y en el CSV, neutralizar solo el inicio de la celda, solo el primer tramo, sin TAB ni CR, o con el `'` al principio de la celda en vez de en el tramo.

**BE-12-009-FIX** añade 12 del CSV: las comillas delante del carácter sin tratar, solo una, obligatorias, solo al inicio de la celda, solo tras `;`, o sin `@`, `+`/`-` o TAB/CR detrás; el `'` después de ellas; solo el primer tramo; y prefijos de más, con comillas en cualquier sitio o sin carácter disparador.
