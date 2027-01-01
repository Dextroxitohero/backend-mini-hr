# `@app/audit`

Evento de auditoría común (12-audit, BE-12-001): quién hizo qué, sobre qué recurso, en qué tenant y con qué resultado. Lo usan 05-rbac, 07-notifications y 12-audit; los demás módulos emiten aquí los suyos.

## Reglas

- **Nunca valores.** `changes` lleva el nombre del campo y el tipo de cambio (`set`, `unset`, `updated`, `added`, `removed`). El nombre lo escribe el código: uno que venga del cliente podría contener un dato. El formato rechaza espacios, `@`, cifras al principio y mayúscula inicial, pero no puede distinguir todo valor de un nombre.
- **Catálogo cerrado.** `AuditAction` y `AuditResourceType` solo se amplían en `audit-catalog.ts`, con la forma `<recurso>.<verbo>` en presente.
- **No cambia la operación.** `recordAudit` no espera ni lanza.
- **Solo añadir.** `AuditRepository` tiene `append`, `findById` y `search`; no hay `update` ni `delete`.
- **Ámbito explícito.** `findById` y `search` exigen un `AuditScope`: un tenant, unas empresas de un tenant, o plataforma (`tenantId = null`). No existe «todos los eventos».

## Emitir un evento desde un módulo nuevo

1. Añade las acciones y el tipo de recurso a `audit-catalog.ts`, y actualiza el test del catálogo.
2. Registra el sink en el módulo: `{ provide: AuditSink, useClass: LogAuditSink }`.
3. Llama a `recordAudit` después de confirmar el cambio, o al denegarlo:

```ts
recordAudit(this.audit, {
  actor: { type: 'user', id: context.userId },
  action: 'role.update',
  resourceType: 'role',
  resourceId: role.id,
  tenantId: context.tenantId, // Del contexto del servidor, nunca del cliente
  companyId, // Opcional: sin él, un actor restringido a empresas no lo verá
  changes: [{ field: 'description', change: 'updated' }],
});

// Denegado: el motivo, en snake_case, va como tercer argumento.
recordAudit(this.audit, attempt, 'role_in_use');
```

En la API, usa `recordContextAudit` (`apps/api/src/modules/rbac`): pone el actor (`platform` o `user`) y el tenant del contexto, y no registra nada si es inválido. Para auditar también el `403` del guard, añade `@AuditDenied` a la ruta.

El `requestId` se toma de `RequestContext`. El id y la fecha los pone el adaptador que guarda el evento: por eso se registra un `NewAuditEvent` y se lee un `AuditEvent`.

## Si algo falla

| Caso                                                        | Resultado                                | Aviso en el log          |
| ----------------------------------------------------------- | ---------------------------------------- | ------------------------ |
| El sink lanza o rechaza                                     | La operación sigue                       | `audit sink failed`      |
| `changes`, `actor.id`, `resourceId` o `companyId` inválidos | Se registra sin ese dato (`[]` o `null`) | `audit event incomplete` |
| Acción, recurso, tipo de actor, tenant o motivo inválidos   | No se registra: el evento sería engañoso | `audit event rejected`   |

Ningún aviso lleva el mensaje del error ni el valor rechazado.

## Límites de los identificadores

- **`resourceId`, hasta 257 caracteres:** dos ids de 128 y `/` (contracts/API.md §13.2). Los demás ids, hasta 128. Se cuentan code points (§11.4), no unidades UTF-16: un emoji es uno.
- **Caracteres que se aceptan (QA L-2, aceptado):** los ids siguen el criterio de `ResourceIdPipe`, que rechaza C0 y DEL. C1, `U+2028` y las marcas bidi pasan: no rompen la línea JSON, aunque pueden alterar cómo se ve en una terminal.
- **Ids del contexto fuera de límite (QA L-3):** con un `tenantId` de más de 128 caracteres o con caracteres de control, el evento se rechaza. Esos límites se validan al resolver el contexto, en 02-auth y 03-tenants, no aquí.
- **Contexto inválido:** no se registra un evento con `tenantId = null`, que significa «operación de plataforma». Quien audita deja solo un aviso sin ids, como `recordContextAudit` en 05-rbac.

## Adaptadores

- `LogAuditSink`: el de runtime hasta que haya persistencia (ADR-009, D-14). Una línea en el log con `actorType`, `actorId` y el resto de campos.
- `InMemoryAuditRepository` (`@app/audit/testing/in-memory-audit.repository`): **solo para Jest**. No está en el índice ni en el build de la librería, y ESLint prohíbe importar `testing/` fuera de `*.spec.ts`, también con `import()` y con el tipo `import("…").X`; lo comprueba `testing/testing-imports.spec.ts`. No detecta rutas calculadas (`import('@app/audit/' + 'testing/x')`, una variable antes de `testing/`), `import('…' as string)` ni `@app/audit/testing.js` (QA BE-12-009 L-1, aceptado).

## Mutaciones comprobadas (BE-12-001 y BE-12-001-FIX)

Son 39. Cada cambio, aplicado por separado, hace fallar al menos un test de `libs/audit` o, en los de 05-rbac, de `role-grant.authorizer.spec.ts` o `record-role-audit.spec.ts`:

- **Cambios** (5): copiar el elemento completo; no validar el formato del campo; no acotar su longitud; no acotar la lista; aceptar cualquier tipo de cambio.
- **Motivo y `resourceId`** (4): `reason` sin ancla final; `reason` sin longitud máxima; `resourceId` de 256; `resourceId` de 258.
- **Evento** (4): conservar propiedades extra del intento; conservarlas del actor; aceptar un tenant inválido; tratar un motivo vacío como éxito.
- **Catálogo** (3): no comprobar la acción; no comprobar el recurso; lista ampliable en ejecución.
- **`requestId`** (2): no validarlo; no tomarlo de `RequestContext`.
- **Fallos** (7): `errorName` sin validar; sin ancla final; de 65 caracteres; sink que lanza, tratado como evento rechazado; rechazo del sink sin capturar; mensaje del error en el log; fallo del log propagado.
- **`LogAuditSink`** (2): escribir el evento entero; no copiar los cambios.
- **Adaptador en memoria** (4): una empresa ve eventos sin empresa; plataforma ve todo; devolver lo guardado sin copiar; exportarlo en el índice.
- **05-rbac** (8): actor `platform`; no pasar el motivo; registrar un evento con un contexto inválido; y en su aviso: añadir un id del contexto, omitir el motivo, omitir el `requestId`, no validarlo, o propagar un fallo del log.

**BE-12-009** añade 9: ids medidos en UTF-16 o solo con el tope previo al recuento; `reason` sin distinguir mayúsculas; evento sin `requestId`; denegación en nivel `info`; credenciales sin redactar en la línea de `LogAuditSink`; `companyId` del actor en el `403` del guard y en las preferencias; y `reason: null` en los éxitos. Los tests recorren todo el catálogo de acciones con sus dos resultados: una acción nueva entra sola en la matriz.

**BE-12-009-FIX** añade 12: ids medidos en grafemas o en UTF-16, y 10 de la regla de ESLint (quitar cada selector, el patrón o las fronteras del monorepo; no ver rutas relativas; afectar a `@nestjs/testing`, a `testing-*` o a los specs; no ver `testing` sin más).
