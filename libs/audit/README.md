# `@app/audit`

Evento de auditoría común (12-audit, BE-12-001): quién hizo qué, sobre qué recurso, en qué tenant y con qué resultado. Lo usa 05-rbac; los demás módulos emiten aquí los suyos.

## Reglas

- **Nunca valores.** `changes` lleva el nombre del campo y el tipo de cambio (`set`, `unset`, `updated`, `added`, `removed`). El nombre lo escribe el código: uno que venga del cliente podría contener un dato. El formato rechaza espacios, `@`, cifras al principio y mayúscula inicial, pero no puede distinguir todo valor de un nombre.
- **Catálogo cerrado.** `AuditAction` y `AuditResourceType` solo se amplían en `audit-catalog.ts`, con la forma `<recurso>.<verbo>` en presente.
- **No cambia la operación.** `recordAudit` no espera ni lanza.
- **Solo añadir.** `AuditRepository` tiene `append` y `search`; no hay `update` ni `delete`.
- **Ámbito explícito.** `search` exige un `AuditScope`: un tenant, unas empresas de un tenant, o plataforma (`tenantId = null`). No existe «todos los eventos».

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

El `requestId` se toma de `RequestContext`. El id y la fecha los pone el adaptador que guarda el evento: por eso se registra un `NewAuditEvent` y se lee un `AuditEvent`.

## Si algo falla

| Caso                                                        | Resultado                                | Aviso en el log          |
| ----------------------------------------------------------- | ---------------------------------------- | ------------------------ |
| El sink lanza o rechaza                                     | La operación sigue                       | `audit sink failed`      |
| `changes`, `actor.id`, `resourceId` o `companyId` inválidos | Se registra sin ese dato (`[]` o `null`) | `audit event incomplete` |
| Acción, recurso, tipo de actor, tenant o motivo inválidos   | No se registra: el evento sería engañoso | `audit event rejected`   |

Ningún aviso lleva el mensaje del error ni el valor rechazado.

## Adaptadores

- `LogAuditSink`: el de runtime hasta que haya persistencia (ADR-009, D-14). Una línea en el log con `actorType`, `actorId` y el resto de campos.
- `InMemoryAuditRepository` (`@app/audit/testing/in-memory-audit.repository`): **solo para Jest**. No está en el índice ni en el build de la librería.

## Mutaciones comprobadas (BE-12-001)

Son 27. Cada cambio, aplicado por separado, hace fallar al menos un test de `libs/audit` o, en los de 05-rbac, de `role-grant.authorizer.spec.ts`:

- **Cambios** (5): copiar el elemento completo; no validar el formato del campo; no acotar su longitud; no acotar la lista; aceptar cualquier tipo de cambio.
- **Evento** (4): conservar propiedades extra del intento; conservarlas del actor; aceptar un tenant inválido; tratar un motivo vacío como éxito.
- **Catálogo** (3): no comprobar la acción; no comprobar el recurso; lista ampliable en ejecución.
- **`requestId`** (2): no validarlo; no tomarlo de `RequestContext`.
- **Fallos** (4): sink que lanza, tratado como evento rechazado; rechazo del sink sin capturar; mensaje del error en el log; fallo del log propagado.
- **`LogAuditSink`** (2): escribir el evento entero; no copiar los cambios.
- **Adaptador en memoria** (4): una empresa ve eventos sin empresa; plataforma ve todo; devolver lo guardado sin copiar; exportarlo en el índice.
- **05-rbac** (3): actor `platform`; atribuir el intento con un contexto inválido; no pasar el motivo.
