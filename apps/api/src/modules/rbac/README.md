# 05-rbac (API)

## Roles: `/api/v1/roles`

`GET` y `POST /roles`, `GET`, `PATCH` y `DELETE /roles/{roleId}`, y `PUT /roles/{roleId}/permissions` (contracts/API.md §11.2), en `roles/`. Cada ruta valida la entrada (`role-input.ts`) y llama a un caso de uso, que usa los puertos de `role.repository.ts` o, para cambiar permisos, `RoleGrantTransactions`.

**En runtime, una petición con sesión y permiso responde `503 SERVICE_UNAVAILABLE`** hasta que haya persistencia (ADR-009). Hoy ninguna llega ahí: sin auth (ADR-004), el guard responde antes `401`.

`RbacModule` registra `UnavailableRoleStore` en `RoleRepository` y `RoleUsageRepository`. El adaptador en memoria está dentro de `roles.controller.spec.ts`. Lo que se decide sin leer nada (`401`, `403`, `400` y el `422` de `POST`) responde igual que con persistencia.

### Orden de las comprobaciones

| Paso | Respuesta                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------ |
| 1    | Permiso de la ruta: `401` o `403`. Un contexto de plataforma solo puede leer                     |
| 2    | Entrada inválida: `400 VALIDATION_FAILED`, con todos los campos. No depende de que el rol exista |
| 3    | El rol no existe, es de otro tenant o de plataforma: `404`, también con un actor restringido     |
| 4    | `RoleGrantAuthorizer`: `422`, primero si es un rol de sistema                                    |
| 5    | `409`: nombre repetido (`CONFLICT`) o rol con asignaciones (`RBAC_ROLE_IN_USE`)                  |

Un id de ruta con caracteres de control (U+0000–U+001F y U+007F) no puede existir: `ResourceIdPipe` responde `404` después del paso 1, sin llegar al puerto, porque PostgreSQL falla con un NUL. En el cuerpo, la consulta o el cursor es un `400` con `invalid`.

### Tenant

Los puertos exigen el tenant y filtran por él. La segunda barrera, por si un adaptador no lo hace, es `assertSameTenant` en las lecturas (en la lista, un solo rol ajeno anula la respuesta) y `RoleGrantAuthorizer` al escribir, que responde el mismo `404` y además lo audita. Vale también para un rol de plataforma: desde un tenant es `404`, nunca `403` ni `422`.

### Nombre único

Se compara con `roleNameKey` (`domain/role-name.ts`): sin espacios en los extremos, sin distinguir mayúsculas y con Unicode en forma NFC, también después de pasar a minúsculas («J̌» y «ǰ» son el mismo nombre). Los acentos sí distinguen. Cuentan todos los roles del tenant, también los de sistema.

El caso de uso no comprueba el nombre antes de escribir, porque otra petición podría usarlo en medio. El adaptador recibe `nameKey` ya calculada y devuelve `name_taken`; en PostgreSQL, con un índice único por tenant y `nameKey`. Del mismo modo, `delete` devuelve `in_use` si el rol se asignó después de consultar `hasAssignments`.

### Entrada y respuesta

Las reglas y los `issue` son los de contracts/API.md §11.4. Además:

- Si falta el cuerpo o no es un objeto, el error `invalid_type` va en el campo `body`.
- Los caracteres de control se buscan después de recortar `name`: un tabulador o un salto de línea en los extremos se recorta, y en medio se rechaza. `description` no se recorta y admite tabuladores y saltos de línea (LF y CR), que se guardan tal cual.
- Un `PATCH` con `{}` pasa por las mismas comprobaciones y devuelve el rol sin guardar ni auditar nada.
- Un `PUT .../permissions` con las mismas claves, en cualquier orden, tampoco guarda ni audita nada.
- `description` no aparece en la respuesta si el rol no tiene.
- Un rol asignado solo a membresías suspendidas también está en uso.

## Asignaciones: `/api/v1/role-assignments`

`GET ?membershipId=…`, `POST` y `DELETE /{membershipId}/{roleId}`, en `role-assignments/`, con el mismo patrón y el mismo `503` en runtime (`UnavailableRoleGrantStore`). El adaptador en memoria está dentro de `role-grants.controller.spec.ts`.

- El orden es el de «Orden al asignar o revocar», después del permiso de la ruta y de validar la entrada.
- `POST` responde `201`, o `200` con la asignación existente si la membresía ya tenía el rol. `DELETE` responde `204` en ambos casos. Solo se audita lo que cambia.
- La idempotencia no exime de las reglas: repetir una asignación que el actor ya no podría hacer responde `422`.
- `GET` exige el mismo alcance que asignar: para un actor restringido, una membresía fuera de sus empresas es `404`. Devuelve todas las asignaciones, sin paginar, y una sola de otro tenant anula la respuesta.
- `membershipId` en la consulta: `required` si falta e `invalid` si está vacío, repetido o con caracteres de control. En el cuerpo, los ids usan `required`, `invalid_type` e `invalid`.
- `assignedBy` es el `userId` de quien asigna.

Las membresías se leen con `MembershipRepository`, provisional hasta 04-users.

## Gestionar roles sin escalar privilegios ni perder administradores

Todo caso de uso que cree, edite o elimine un rol, cambie sus permisos, lo asigne o lo revoque llama a `RoleGrantAuthorizer` antes de escribir. También protege los roles de sistema y al último administrador:

```ts
const role = await tx.roles.findById(tenantId, roleId);
if (!role) throw new AppException('NOT_FOUND');
this.grants.assertCanChangePermissions(context, role, permissionKeys);
```

Cambiar permisos, asignar y revocar se hacen dentro de `RoleGrantTransactions.run` (ver «Concurrencia»).

No llames a `AccessPolicy.assertCanAccess` con un rol. Los roles no llevan `companyId`, así que un actor restringido a empresas recibiría ahí `404` en vez del `422 RBAC_PRIVILEGE_ESCALATION` de contracts/API.md §11.5, y el intento no se auditaría. El autorizador ya comprueba el tenant del rol.

| Método                                                             | Operación                                 |
| ------------------------------------------------------------------ | ----------------------------------------- |
| `assertCanCreateRole(actor, newRole)`                              | Crear un rol con sus permisos             |
| `assertCanMutateRole(actor, role, action)`                         | Editar o eliminar, sin cambiar permisos   |
| `assertRoleNotInUse(actor, role, inUse)`                           | Eliminar: el rol no tiene asignaciones    |
| `assertCanChangePermissions(actor, role, next)`                    | Sustituir los permisos por `next`         |
| `assertCanReadAssignments(actor, membership)`                      | Leer las asignaciones; no se audita       |
| `assertCanAssignRole(actor, role, membership)`                     | Asignar el rol, también a uno mismo       |
| `assertCanRevokeRole(actor, role, membership)`                     | Revocar el rol                            |
| `await assertAdministratorRemains(actor, role, membership, state)` | Revocar: el tenant conserva administrador |

- Lanzan `AppException` o no devuelven nada. Todos son síncronos menos `assertAdministratorRemains`, que cuenta en el repositorio: sin `await` no protege nada (lo detecta la regla `no-floating-promises` del lint).
- No comprueban el permiso de la ruta (lo hace `@RequirePermissions`).
- `role` y `membership` se leen del repositorio, nunca del cuerpo de la petición. `membership` lleva su `companyAccess`.

### Roles de sistema

Un rol `type: 'system'` no se edita ni elimina, ni cambian sus permisos: `422 RBAC_SYSTEM_ROLE_IMMUTABLE`. Sí se asigna y se revoca.

`assertCanMutateRole` y `assertCanChangePermissions` lo comprueban después del tenant (`404`) y de la plataforma (`403`, solo desde un contexto de plataforma), y antes de las reglas de escalamiento. Está en ellos y no en un autorizador aparte para que ese orden no dependa del caso de uso y nadie pueda olvidar la llamada.

### Último administrador activo

Revocar una asignación no puede dejar al tenant sin administradores: `409 RBAC_LAST_ADMIN`.

- **Rol administrador:** lo define solo `isAdministratorRole` (`domain/administrator-role.ts`): rol de tenant, `system`, activo y con `roles:update`, `role-assignments:create` y `role-assignments:delete`. Es interino (contracts/API.md §11.5).
- **Recuento:** `ActiveAdministratorRepository.countActiveAdministrators(tenantId, { excludingMembershipId, excludingRoleId })` cuenta las membresías distintas, sin restricción de empresa, que conservan algún rol administrador. Excluye solo esa pareja membresía-rol: quien tiene dos roles administradores sigue contando si pierde uno.
- **Membresías restringidas a empresas:** no cuentan, porque no pueden gestionar roles (D-11). El adaptador debe filtrar por el alcance de empresa persistido (C-11 de ADR-009).
  - Si el único otro administrador está restringido, la revocación responde `409`.
  - Revocar el rol administrador de una membresía restringida se permite sin contar. Si no queda ningún administrador sin restricción, el tenant ya no podía gestionar roles, y esta regla no lo repara. Aun así, revocar puede empeorarlo: una membresía restringida sí asigna y revoca roles dentro de sus empresas, y al perder la última, el tenant pierde también la gestión de asignaciones en ellas.
- **Membresías suspendidas o dadas de baja:** los puertos actuales no llevan el estado de la membresía, así que el recuento no puede distinguirlas. Hasta que exista (04-users), una suspendida sin restricción contaría como administradora y permitiría revocar a la última que sí está activa. Entonces el adaptador debe contar solo las activas, y suspender o dar de baja a la última debe aplicar esta misma regla.
- **No se inyecta:** `RevokeRoleUseCase` lo recibe en `tx.administrators` y lo pasa en `state.administrators`. Así no se puede contar fuera de la transacción.
- **Plataforma:** la regla también valdrá allí si se habilita la gestión de sus roles (D-9). Hoy son de solo lectura y revocarlos responde `403` antes de contar.

```ts
// Dentro de RoleGrantTransactions.run.
this.grants.assertCanRevokeRole(context, role, membership);
const existing = await tx.assignments.find(tenantId, membershipId, roleId);
if (!existing) return false;
await this.grants.assertAdministratorRemains(context, role, membership, {
  assigned: true,
  administrators: tx.administrators,
});
await tx.assignments.delete(tenantId, membershipId, roleId);
```

### Concurrencia

`RoleGrantTransactions.run(tenantId, work)` (`role-grant.transactions.ts`) declara lo que debe cumplir el adaptador: las transacciones de un tenant se comportan como si fueran una detrás de otra. Los casos de uso leen y escriben solo con `tx` y auditan el cambio después de confirmar.

Leer y escribir en la misma transacción no basta: en `READ COMMITTED`, el nivel por defecto de PostgreSQL, otra puede confirmar cambios entre la lectura y la escritura.

- **Al cambiar permisos:** A lee que el rol tiene `x`, B la quita y confirma, y A guarda `x` como si la conservara. A acaba de otorgar una clave que quizá no tiene.
- **Al asignar:** A comprueba los permisos del rol, B le añade uno y A lo asigna sin haberlo comprobado.

- **Al revocar:** quedan los administradores A y B, con roles distintos. Una petición revoca a A y otra a B a la vez; cada una cuenta al otro, ambas confirman y el tenant se queda en 0.

En los dos primeros casos bastaría con bloquear la fila del rol antes de leer sus permisos. Al revocar no, porque cada petición bloquea una fila distinta. Opciones válidas en PostgreSQL:

- **Recomendada:** bloquear la fila del tenant con `SELECT … FOR NO KEY UPDATE` antes de la primera lectura y hasta confirmar. Cubre los tres casos. No uses `FOR UPDATE`: choca con el `FOR KEY SHARE` que toma cada inserción con una FK al tenant y frenaría las de otros módulos. `FOR NO KEY UPDATE` no choca con él, pero sí excluye a otra transacción igual.
- Bloquear la fila del rol y, al revocar, además todas las asignaciones a roles administradores del tenant, en un orden fijo (por ejemplo, por membresía y rol) para evitar interbloqueos. En `READ COMMITTED`, el recuento va en una consulta posterior a la que obtiene el bloqueo.
- `SERIALIZABLE`, repitiendo la operación completa si hay conflicto.

En cualquiera de ellas, `run` decide según el error:

| Error                                                         | Qué hace `run`                                                                                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Conflicto de serialización (`40001`) o interbloqueo (`40P01`) | Repite `work` completo en una transacción nueva, con un límite de intentos, **también si surgió en una consulta dentro de `work`**. Al agotarlos, lo propaga |
| Cualquier otro error de `work` (`404`, `422`, `409`…)         | Lo propaga sin repetir                                                                                                                                       |

El conflicto también puede surgir al confirmar, cuando `work` ya ha terminado bien. Para que la repetición funcione, un caso de uso:

- no captura los errores de `tx`;
- audita el **cambio** (`succeeded`) después de confirmar. Dentro de `work` registraría cambios no confirmados, o el mismo varias veces.

Las **denegaciones** (`denied`) sí se auditan dentro de `work`, desde `RoleGrantAuthorizer`: su `404`, `403`, `422` o `409` se propaga sin repetir, así que se registran una sola vez y no dependen de que se confirme nada.

`role-grants.controller.spec.ts` intercala dos peticiones operación a operación en cada caso, y comprueba que cada escritura hace sus lecturas en su misma transacción. Repite la prueba con un bloqueo insuficiente (solo el rol, o ninguno) para demostrar que la carrera ocurriría.

Lo mismo se aplica a cualquier otra operación que quite administradores, como desactivar un rol de sistema, restringir a empresas una membresía, suspenderla o darla de baja, cuando existan. El alcance de empresa de la membresía también se lee con el bloqueo ya tomado: si se leyera antes, otra petición podría quitarle la restricción y se revocaría sin contar.

### Actor restringido a empresas

Los roles valen en todas las empresas de cada membresía, así que el alcance de empresa cuenta como parte del ámbito (contracts/API.md §11.5; interino hasta D-11). Un actor restringido:

- solo asigna o revoca roles a membresías restringidas cuyas empresas estén todas entre las suyas; cualquier otra responde `404 NOT_FOUND`, igual que si no existiera;
- no crea, edita ni elimina roles, ni cambia sus permisos, tampoco para quitarlos: `422 RBAC_PRIVILEGE_ESCALATION`.

### Orden al asignar o revocar

Una respuesta distinta de `404` revela que la membresía existe, así que el alcance se comprueba antes que nada. Todo ocurre en la misma transacción:

1. Leer el rol y la membresía con el tenant del actor. Si falta alguno, `new AppException('NOT_FOUND')`, sin otro mensaje ni `details`.
2. Llamar a `assertCanAssignRole` o `assertCanRevokeRole`. Comprueban primero el tenant y la empresa de la membresía y el tenant del rol (`404`), y después el resto: los datos del rol, el ámbito y los permisos (`403` o `422`).
3. Solo entonces, si la asignación ya existía (`200`) o si ya no existe (`204`). En ambos casos se responde sin comprobar nada más.
4. Al revocar, al final, el último administrador (`409`), con `assertAdministratorRemains`. Recibe `assigned`: si es `false`, no cuenta.

Como el paso 1 lee con el tenant del actor, un rol o una membresía de plataforma responden `404` desde un tenant. Por eso ningún endpoint produce `RBAC_SCOPE_MISMATCH` mientras los roles de plataforma sean de solo lectura (D-9, §11.5): el código queda reservado, y la política lo conserva como defensa en profundidad, siempre después del tenant y la empresa. Con un adaptador que no filtrara, la respuesta desde un tenant también sería `404`.

La auditoría sí distingue el motivo: `company_not_held` u `out_of_scope`.

### Dónde está

Las reglas están en `domain/role-grant.policy.ts` y `domain/administrator-role.ts`, como funciones puras. Viven aquí y no en `libs/authz` porque solo las usa este módulo: la librería decide si alguien **accede**; esto, si puede **otorgar**.

Los códigos `RBAC_*` se definen solo en `domain/rbac-errors.ts` y se lanzan con `rbacException(code, details?)`.

## Auditoría

Los eventos son los de `@app/audit` (12-audit, `libs/audit/README.md`). En runtime, hasta que haya persistencia (ADR-009), `AuditSink` es `LogAuditSink`, que escribe una línea en el log estructurado. Cada evento registra quién, qué y sobre qué recurso, sin claves de permiso ni nombres de rol. `outcome` es `succeeded` en un cambio ya guardado y `denied` en un intento denegado, que lleva además el motivo (`reason`).

| `action`                  | `resourceType`    | `resourceId`                       | `changes`                                                                   |
| ------------------------- | ----------------- | ---------------------------------- | --------------------------------------------------------------------------- |
| `role.create`             | `role`            | `<roleId>`, o `null` si se deniega |                                                                             |
| `role.update`             | `role`            | `<roleId>`                         | `name` (`updated`) y `description` (`set`, `unset` o `updated`), si cambian |
| `role.delete`             | `role`            | `<roleId>`                         |                                                                             |
| `role.permissions.update` | `role`            | `<roleId>`                         | `permissions`: `added`, `removed` o los dos                                 |
| `role-assignment.create`  | `role-assignment` | `<membershipId>/<roleId>`          |                                                                             |
| `role-assignment.delete`  | `role-assignment` | `<membershipId>/<roleId>`          |                                                                             |

Las acciones están en el catálogo cerrado de `@app/audit`. `actor.type` es `platform` en un contexto de plataforma y `user` en los demás, con el `userId` del contexto. Los roles no tienen empresa: `companyId` es `null`. Con un contexto inválido no se registra el evento: queda un `warn` `audit event rejected` con `action`, `reason` y `requestId`.

**`changes`** solo lleva nombres de campo: ni claves de permiso, ni cuántas, ni valores. Un `PATCH` que repite lo que ya había se guarda y se audita con la lista vacía. Al denegar un cambio de permisos, `changes` dice lo que se intentó (contracts/API.md §13.1), salvo con `out_of_scope` o `invalid_input`: diría algo de un rol ajeno, o no se puede comparar. Tampoco lo lleva otra denegación, como `system_role_immutable`, si las claves guardadas no son una lista de textos: se responde y se audita igual, sin `changes`.

**`403` del guard (BE-12-002):** lo audita `AuditedPermissionsGuard`, el guard global, en las rutas con `@AuditDenied(acción, recurso, id)`. El motivo es `permission_missing`, o `actor_scope_not_allowed` en un contexto de plataforma o `self`. El recurso no se lee: `resourceId` es el de la ruta, escrito por el cliente, y puede no existir; al crear es `null`. Uno que no cumple los límites de `@app/audit` también es `null`. Otro módulo puede usar el decorador (se exporta en `index.ts`) en una ruta de tenant que cambie algo.

No se auditan las lecturas, un `401`, un `404` porque el repositorio no encontró el rol, los errores de validación ni un nombre repetido.

Se registra con `recordContextAudit` (`record-context-audit.ts`), que toma el actor y el tenant del contexto y llama a `recordAudit`; `recordRoleAudit` es lo mismo con los motivos de este módulo. No espera ni lanza. Si falla, se anota en el log: la denegación se mantiene y un cambio ya guardado se responde como tal. Por eso hoy se puede perder el evento de un cambio; cuando haya persistencia se decidirá si se guarda en la misma transacción (D-14).

## Matriz de autorización (BE-05-010)

Dos matrices prueban la cadena completa, de la sesión y los roles a la respuesta HTTP. Todas las filas de rbac envían cabeceras falsificadas: unas, solo `x-membership-id`; las demás, usuario, membresía, tenant, empresa, ámbito y permisos. Las de `libs/authz` se ejecutan con y sin ellas.

- `libs/authz/src/authorization-matrix.spec.ts`: guard y `AccessPolicy`, con rutas sintéticas.
- `authorization-matrix.spec.ts` (este módulo): cada ruta con permiso contra cada tipo de actor, y los recursos propios y ajenos. Falla si aparece una ruta que no esté en la tabla.

Estos casos ya estaban cubiertos por separado, con el contexto puesto a mano o sin cabeceras:

| Casos                                                      | Dónde                                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Decoradores del guard por ámbito, `401` y `403`            | `permissions.guard.spec.ts`, «matriz de acceso»                                                          |
| `AccessPolicy` sin HTTP: tenant, empresa y dueño           | `access-policy.spec.ts`                                                                                  |
| Rol inactivo, ajeno o con claves desconocidas, sin HTTP    | `resolve-effective-permissions.spec.ts`                                                                  |
| Contextos y cabeceras en `GET /permissions` y `/effective` | `permissions.controller.spec.ts`, `effective-permissions.spec.ts`                                        |
| Permiso exacto, `self`, plataforma y sin sesión, por ruta  | `roles.controller.spec.ts` y `role-grants.controller.spec.ts`, «permiso de la ruta»                      |
| Rol o membresía de otro tenant (`404`)                     | Los mismos, «aislamiento por tenant»                                                                     |
| Empresa ajena y restringida (`404`, `422`), escalamiento   | `role-grants.controller.spec.ts`, «actor restringido a empresas» y «reglas»; `role-grant.policy.spec.ts` |

## Mutaciones comprobadas (BE-05-010)

Son 37. Cada cambio, aplicado por separado, hace fallar al menos un test de las matrices o de `role-grants.controller.spec.ts`:

- **Sin contexto** (1)
  - Guard: tratar la falta de sesión como 403
- **Tenant** (2)
  - AccessPolicy: no comparar el tenant del recurso
  - Resolutor: aceptar un rol de otro tenant
- **Plataforma** (2)
  - Permitir permisos de tenant en un contexto de plataforma
  - Permitir permisos de plataforma en un contexto de tenant
- **Empresa** (4)
  - AccessPolicy: no comprobar la empresa del recurso
  - AccessPolicy: aceptar un recurso sin empresa con un actor restringido
  - Aceptar un alcance restringido sin empresas
  - Rutas de rbac: no comprobar las empresas de la membresía
- **Self** (2)
  - AccessPolicy: no comprobar el dueño
  - Permitir permisos de tenant y empresa en un contexto self
- **Denegación por recurso** (1)
  - AccessPolicy: responder 403 en vez de 404
- **Rol inactivo** (1)
  - Resolutor: no comprobar que el rol esté activo
- **Permiso inexistente** (1)
  - Resolutor: aceptar `recurso:*` como comodín
- **Cabeceras** (6)
  - Tomar el usuario de `x-user-id`
  - Tomar la membresía de `x-membership-id`
  - Tomar el tenant de `x-tenant-id`
  - Tomar la empresa de `x-company-id`
  - Tomar el ámbito de `x-scope`
  - Sumar los permisos de `x-permissions`
- **Rutas de rbac** (3)
  - Permitir otorgar permisos no poseídos
  - Permitir que un actor restringido gestione roles
  - Añadir una ruta que no está en la matriz
- **L-1: reintento** (6)
  - Asignar: auditar dentro de `work`, antes de guardar
  - Asignar: auditar dentro de `work`, después de guardar
  - Revocar: auditar dentro de `work`, después de guardar
  - PUT: auditar dentro de `work`, después de guardar
  - Revocar: capturar los errores de `tx` y responder 409
  - PUT: capturar los errores de `tx` y responder 409
- **L-3: rol de sistema** (1)
  - Eximir a los roles `system` de la comprobación de permisos al asignar
- **L-4: transacción anterior** (7)
  - Asignar: leer antes el rol
  - Asignar: leer antes la membresía
  - Asignar: leer antes la asignación
  - Revocar: leer antes el rol
  - Revocar: leer antes la membresía
  - Revocar: leer antes la asignación
  - PUT: leer antes el rol

L-2 (el tipo de bloqueo de la fila del tenant) solo está documentado: sin adaptador de PostgreSQL no hay SQL que un test pueda comprobar.

## Mutaciones comprobadas (BE-05-006)

Son 53. Cada cambio, aplicado por separado, hace fallar al menos un test del módulo:

- **Alcance** (11)
  - PUT: no comprobar las reglas del rol
  - PUT: tratar un rol no encontrado como existente
  - POST: no llamar a assertCanAssignRole
  - POST: comprobar la idempotencia antes que las reglas
  - POST: ignorar que falta el rol o la membresía (403)
  - DELETE: no llamar a assertCanRevokeRole antes de la idempotencia
  - DELETE: 204 si falta el rol o la membresía
  - GET: no comprobar el alcance de la membresía
  - GET: lista vacía si la membresía no existe
  - GET: sin segunda barrera en las asignaciones
  - GET: segunda barrera solo en la primera asignación
- **Idempotencia** (8)
  - PUT: guardar y auditar también el mismo conjunto
  - PUT: comparar solo el número de claves
  - PUT: comparar sin el número de claves
  - PUT: no quitar las claves repetidas
  - POST: crear aunque exista
  - POST: responder siempre 201
  - POST: auditar aunque ya existiera
  - DELETE: contar administradores aunque no exista
- **Último administrador** (3)
  - DELETE: no llamar a assertAdministratorRemains
  - DELETE: borrar antes de contar
  - DELETE: pasar assigned: false
- **Concurrencia** (4)
  - Adaptador de Jest: bloquear solo el rol
  - Adaptador de Jest: sin bloqueo
  - DELETE: borrar en otra transacción, después de contar
  - PUT: guardar en otra transacción
- **Auditoría** (5)
  - PUT: no auditar el cambio
  - PUT: auditar como role.update
  - POST: no auditar la asignación
  - DELETE: no auditar la revocación
  - DELETE: auditar aunque no hubiera nada que revocar
- **L-1: rol de plataforma** (3)
  - Editar, eliminar, PUT y revocar: ámbito antes que tenant (403)
  - Asignar: no comprobar el tenant de un rol de plataforma (422)
  - No comprobar el tenant del rol al editar, eliminar, cambiar permisos o revocar
- **L-2: lista de roles** (1)
  - Lista de roles: segunda barrera solo en el primero
- **L-3: caracteres de control** (12)
  - ResourceIdPipe: no comprobar nada
  - ResourceIdPipe: responder 400
  - Sin ResourceIdPipe en roles: get
  - Sin ResourceIdPipe en roles: update
  - Sin ResourceIdPipe en roles: delete
  - Sin ResourceIdPipe en roles: replacePermissions
  - Sin ResourceIdPipe al revocar: membershipId
  - Sin ResourceIdPipe al revocar: roleId
  - Cursor: no comprobar la clave
  - Cursor: no comprobar el id
  - Consulta y cuerpo: admitir caracteres de control
  - Buscar solo NUL
- **L-4: nombre único** (1)
  - roleNameKey: no normalizar después de toLowerCase
- **Rutas** (5)
  - PUT: exigir roles:read
  - role-assignments:read: exigir otro permiso
  - role-assignments:create: exigir otro permiso
  - role-assignments:delete: exigir otro permiso
  - Runtime: un puerto sin el adaptador 503

## Mutaciones comprobadas (BE-12-002)

Son 34, con las de 07-notifications. Cada cambio, aplicado por separado, hace fallar al menos un test:

- **Actor y contexto** (4): siempre `user`; `self` como `platform`; evento con un contexto inválido; sin `reason`.
- **Guard** (8): no auditar; auditar cualquier error; tragarse el error; id sin validar; un solo motivo; resolver el contexto dos veces; `DELETE /roles/{roleId}` o el reintento sin `@AuditDenied`.
- **Reintento** (8): id sin normalizar; sin evento de éxito; registrarlo antes de reintentar; un `503` como denegación; no auditar el `409`; empresa de otro tenant; `companyId` siempre `null`; motivos de ámbito cambiados.
- **Preferencias** (6): todas las combinaciones en vez de las que cambian; evento sin cambios; otro tipo de cambio; campo sin canal; crítico sin auditar; `resourceId` en plataforma.
- **`changes` de roles** (8): `added` como `removed`; sin `removed`; los de un rol ajeno; comparar datos fuera de tipo; `name` o `description` sin comparar; `unset` o `set` como `updated`.
