# 05-rbac (API)

## Gestionar roles sin escalar privilegios ni perder administradores

Todo caso de uso que cree, edite o elimine un rol, cambie sus permisos, lo asigne o lo revoque llama a `RoleGrantAuthorizer` antes de escribir. También protege los roles de sistema y al último administrador:

```ts
const role = await this.roles.findById(context.tenantId, roleId);
if (!role) throw new AppException('NOT_FOUND');
this.grants.assertCanChangePermissions(context, role, permissionKeys);
```

No llames a `AccessPolicy.assertCanAccess` con un rol. Los roles no llevan `companyId`, así que un actor restringido a empresas recibiría ahí `404` en vez del `422 RBAC_PRIVILEGE_ESCALATION` de contracts/API.md §11.5, y el intento no se auditaría. El autorizador ya comprueba el tenant del rol.

| Método                                                             | Operación                                 |
| ------------------------------------------------------------------ | ----------------------------------------- |
| `assertCanCreateRole(actor, newRole)`                              | Crear un rol con sus permisos             |
| `assertCanMutateRole(actor, role, action)`                         | Editar o eliminar, sin cambiar permisos   |
| `assertCanChangePermissions(actor, role, next)`                    | Sustituir los permisos por `next`         |
| `assertCanAssignRole(actor, role, membership)`                     | Asignar el rol, también a uno mismo       |
| `assertCanRevokeRole(actor, role, membership)`                     | Revocar el rol                            |
| `await assertAdministratorRemains(actor, role, membership, state)` | Revocar: el tenant conserva administrador |

- Lanzan `AppException` o no devuelven nada. Todos son síncronos menos `assertAdministratorRemains`, que cuenta en el repositorio: sin `await` no protege nada (lo detecta la regla `no-floating-promises` del lint).
- No comprueban el permiso de la ruta (lo hace `@RequirePermissions`).
- `role` y `membership` se leen del repositorio, nunca del cuerpo de la petición. `membership` lleva su `companyAccess`.

### Roles de sistema

Un rol `type: 'system'` no se edita ni elimina, ni cambian sus permisos: `422 RBAC_SYSTEM_ROLE_IMMUTABLE`. Sí se asigna y se revoca.

`assertCanMutateRole` y `assertCanChangePermissions` lo comprueban después del tenant (`404`) y de la plataforma (`403`), y antes de las reglas de escalamiento. Está en ellos y no en un autorizador aparte para que ese orden no dependa del caso de uso y nadie pueda olvidar la llamada.

### Último administrador activo

Revocar una asignación no puede dejar al tenant sin administradores: `409 RBAC_LAST_ADMIN`.

- **Rol administrador:** lo define solo `isAdministratorRole` (`domain/administrator-role.ts`): rol de tenant, `system`, activo y con `roles:update`, `role-assignments:create` y `role-assignments:delete`. Es interino (contracts/API.md §11.5).
- **Recuento:** `ActiveAdministratorRepository.countActiveAdministrators(tenantId, { excludingMembershipId, excludingRoleId })` cuenta las membresías distintas, sin restricción de empresa, que conservan algún rol administrador. Excluye solo esa pareja membresía-rol: quien tiene dos roles administradores sigue contando si pierde uno.
- **Membresías restringidas a empresas:** no cuentan, porque no pueden gestionar roles (D-11). El adaptador debe filtrar por el alcance de empresa persistido (C-11 de ADR-009).
  - Si el único otro administrador está restringido, la revocación responde `409`.
  - Revocar el rol administrador de una membresía restringida se permite sin contar. Si no queda ningún administrador sin restricción, el tenant ya estaba sin administración: esta regla no lo bloquea, porque revocar no lo empeora, ni tampoco lo repara.
- **Membresías suspendidas o dadas de baja:** los puertos actuales no llevan el estado de la membresía, así que el recuento no puede distinguirlas. Hasta que exista (04-users), una suspendida sin restricción contaría como administradora y permitiría revocar a la última que sí está activa. Entonces el adaptador debe contar solo las activas, y suspender o dar de baja a la última debe aplicar esta misma regla.
- **Sin adaptador:** en runtime no hay ninguno registrado porque ningún endpoint lo usa. BE-05-006 lo pasa en `state.administrators`, ligado a su transacción, en vez de inyectarlo: así no se puede contar fuera de ella.
- **Plataforma:** la regla también valdrá allí si se habilita la gestión de sus roles (D-9). Hoy son de solo lectura y revocarlos responde `403` antes de contar.

```ts
// Dentro de la transacción, con el bloqueo ya tomado.
this.grants.assertCanRevokeRole(context, role, membership);
const assigned = await tx.assignments.exists(tenantId, membershipId, roleId);
await this.grants.assertAdministratorRemains(context, role, membership, {
  assigned,
  administrators: tx.administrators,
});
if (assigned) await tx.assignments.delete(tenantId, membershipId, roleId);
```

### Concurrencia

Leer y escribir en la misma transacción no basta: en `READ COMMITTED`, el nivel por defecto de PostgreSQL, otra puede confirmar cambios entre la lectura y la escritura.

- **Al cambiar permisos:** A lee que el rol tiene `x`, B la quita y confirma, y A guarda `x` como si la conservara. A acaba de otorgar una clave que quizá no tiene.
- **Al asignar:** A comprueba los permisos del rol, B le añade uno y A lo asigna sin haberlo comprobado.

En ambos casos hay que bloquear la fila del rol (`SELECT … FOR UPDATE` o equivalente) **antes** de leer sus permisos y mantener el bloqueo hasta confirmar, o usar `SERIALIZABLE` y reintentar la operación completa si hay conflicto. El puerto del repositorio debe declararlo (BE-05-006, criterio 5).

- **Al revocar:** quedan los administradores A y B. Una petición revoca a A y otra a B a la vez; cada una cuenta al otro, ambas confirman y el tenant se queda en 0.

Aquí no basta con bloquear la asignación que se revoca, porque cada petición bloquea una distinta. BE-05-006 debe contar y revocar en la misma transacción, con una de estas opciones:

- un bloqueo común a todo el tenant, tomado **antes** de contar y mantenido hasta confirmar: la fila del tenant, o todas las asignaciones a roles administradores del tenant con `SELECT … FOR UPDATE` en un orden fijo (por ejemplo, por membresía y rol) para evitar interbloqueos. En `READ COMMITTED`, el recuento va en una consulta posterior a la que obtiene el bloqueo;
- `SERIALIZABLE`, reintentando la operación completa si hay conflicto.

Lo mismo se aplica a cualquier otra operación que quite administradores, como desactivar un rol de sistema, restringir a empresas una membresía, suspenderla o darla de baja, cuando existan. El alcance de empresa de la membresía también se lee con el bloqueo ya tomado: si se leyera antes, otra petición podría quitarle la restricción y se revocaría sin contar.

### Actor restringido a empresas

Los roles valen en todas las empresas de cada membresía, así que el alcance de empresa cuenta como parte del ámbito (contracts/API.md §11.5; interino hasta D-11). Un actor restringido:

- solo asigna o revoca roles a membresías restringidas cuyas empresas estén todas entre las suyas; cualquier otra responde `404 NOT_FOUND`, igual que si no existiera;
- no crea, edita ni elimina roles, ni cambia sus permisos, tampoco para quitarlos: `422 RBAC_PRIVILEGE_ESCALATION`.

### Orden al asignar o revocar

Una respuesta distinta de `404` revela que la membresía existe, así que el alcance se comprueba antes que nada:

1. Leer el rol y la membresía con el tenant del actor. Si falta alguno, `new AppException('NOT_FOUND')`, sin otro mensaje ni `details`.
2. Llamar a `assertCanAssignRole` o `assertCanRevokeRole`. Comprueban primero el tenant y la empresa de la membresía (`404`) y después todo lo que depende del rol: sus datos, el ámbito y los permisos (`403`, `404` o `422`).
3. Solo entonces, si la asignación ya existía (`200`) o si ya no existe (`204`). En ambos casos se responde sin comprobar nada más.
4. Al revocar, al final, el último administrador (`409`), con `assertAdministratorRemains`. Recibe `assigned`: si es `false`, no cuenta.

Como el paso 1 lee con el tenant del actor, un rol o una membresía de plataforma responden `404` desde un tenant. Por eso ningún endpoint produce `RBAC_SCOPE_MISMATCH` mientras los roles de plataforma sean de solo lectura (D-9, §11.5): el código queda reservado, y la política lo conserva como defensa en profundidad, siempre después del tenant y la empresa.

La auditoría sí distingue el motivo: `company_not_held` u `out_of_scope`.

### Dónde está

Las reglas están en `domain/role-grant.policy.ts` y `domain/administrator-role.ts`, como funciones puras. Viven aquí y no en `libs/authz` porque solo las usa este módulo: la librería decide si alguien **accede**; esto, si puede **otorgar**.

Los códigos `RBAC_*` se definen solo en `domain/rbac-errors.ts` y se lanzan con `rbacException(code, details?)`.

## Auditoría

`AuditSink` es el puerto de auditoría hasta que exista 12-audit. En runtime es `LogAuditSink`, que escribe una línea en el log estructurado. Cada denegación registra quién, qué, sobre qué recurso y el motivo, sin claves de permiso.

| `action`                  | `resourceType`    | `resourceId`              |
| ------------------------- | ----------------- | ------------------------- |
| `role.create`             | `role`            | `null`                    |
| `role.update`             | `role`            | `<roleId>`                |
| `role.delete`             | `role`            | `<roleId>`                |
| `role.permissions.update` | `role`            | `<roleId>`                |
| `role-assignment.create`  | `role-assignment` | `<membershipId>/<roleId>` |
| `role-assignment.delete`  | `role-assignment` | `<membershipId>/<roleId>` |

Estos nombres pueden cambiar en 12-audit, que los unificará con los del frontend (D-12).

El registro no se espera. Si falla, se anota en el log y la operación sigue denegada.
