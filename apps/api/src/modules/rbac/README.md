# 05-rbac (API)

## Impedir el escalamiento de privilegios

Todo caso de uso que cree, edite o elimine un rol, cambie sus permisos, lo asigne o lo revoque llama a `RoleGrantAuthorizer` antes de escribir:

```ts
const role = await this.roles.findById(context.tenantId, roleId);
if (!role) throw new AppException('NOT_FOUND');
this.grants.assertCanChangePermissions(context, role, permissionKeys);
```

No llames a `AccessPolicy.assertCanAccess` con un rol. Los roles no llevan `companyId`, así que un actor restringido a empresas recibiría ahí `404` en vez del `422 RBAC_PRIVILEGE_ESCALATION` de contracts/API.md §11.5, y el intento no se auditaría. El autorizador ya comprueba el tenant del rol.

| Método                                          | Operación                               |
| ----------------------------------------------- | --------------------------------------- |
| `assertCanCreateRole(actor, newRole)`           | Crear un rol con sus permisos           |
| `assertCanMutateRole(actor, role, action)`      | Editar o eliminar, sin cambiar permisos |
| `assertCanChangePermissions(actor, role, next)` | Sustituir los permisos por `next`       |
| `assertCanAssignRole(actor, role, membership)`  | Asignar el rol, también a uno mismo     |
| `assertCanRevokeRole(actor, role, membership)`  | Revocar el rol                          |

- Son síncronos: lanzan `AppException` o no devuelven nada.
- No comprueban el permiso de la ruta (lo hace `@RequirePermissions`) ni si el rol es de sistema o si queda algún administrador activo.
- `role` y `membership` se leen del repositorio, nunca del cuerpo de la petición. `membership` lleva su `companyAccess`.

### Concurrencia

Leer y escribir en la misma transacción no basta: en `READ COMMITTED`, el nivel por defecto de PostgreSQL, otra puede confirmar cambios entre la lectura y la escritura.

- **Al cambiar permisos:** A lee que el rol tiene `x`, B la quita y confirma, y A guarda `x` como si la conservara. A acaba de otorgar una clave que quizá no tiene.
- **Al asignar:** A comprueba los permisos del rol, B le añade uno y A lo asigna sin haberlo comprobado.

En ambos casos hay que bloquear la fila del rol (`SELECT … FOR UPDATE` o equivalente) **antes** de leer sus permisos y mantener el bloqueo hasta confirmar, o usar `SERIALIZABLE` y reintentar la operación completa si hay conflicto. El puerto del repositorio debe declararlo (BE-05-006, criterio 5).

### Actor restringido a empresas

Los roles valen en todas las empresas de cada membresía, así que el alcance de empresa cuenta como parte del ámbito (contracts/API.md §11.5; interino hasta D-11). Un actor restringido:

- solo asigna o revoca roles a membresías restringidas cuyas empresas estén todas entre las suyas; cualquier otra responde `404 NOT_FOUND`, igual que si no existiera;
- no crea, edita ni elimina roles, ni cambia sus permisos, tampoco para quitarlos: `422 RBAC_PRIVILEGE_ESCALATION`.

### Orden al asignar o revocar

Una respuesta distinta de `404` revela que la membresía existe, así que el alcance se comprueba antes que nada:

1. Leer el rol y la membresía con el tenant del actor. Si falta alguno, `new AppException('NOT_FOUND')`, sin otro mensaje ni `details`.
2. Llamar a `assertCanAssignRole` o `assertCanRevokeRole`. Comprueban primero el tenant y la empresa de la membresía (`404`) y después todo lo que depende del rol: sus datos, el ámbito y los permisos (`403`, `404` o `422`).
3. Solo entonces, lo demás: si la asignación ya existía (`200`), si ya no existe (`204`) o si es el último administrador (`409`).

Como el paso 1 lee con el tenant del actor, un rol o una membresía de plataforma responden `404` desde un tenant. Por eso ningún endpoint produce `RBAC_SCOPE_MISMATCH` mientras los roles de plataforma sean de solo lectura (D-9, §11.5): el código queda reservado, y la política lo conserva como defensa en profundidad, siempre después del tenant y la empresa.

La auditoría sí distingue el motivo: `company_not_held` u `out_of_scope`.

### Dónde está

Las reglas están en `domain/role-grant.policy.ts`, como funciones puras. Viven aquí y no en `libs/authz` porque solo las usa este módulo: la librería decide si alguien **accede**; esto, si puede **otorgar**.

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
