# 05-rbac (API)

## Impedir el escalamiento de privilegios

Todo caso de uso que cree, edite o elimine un rol, cambie sus permisos, lo asigne o lo revoque llama a `RoleGrantAuthorizer` antes de escribir:

```ts
const role = await this.roles.findById(context.tenantId, roleId);
this.policy.assertCanAccess(context, 'roles:update', role);
this.grants.assertCanChangePermissions(context, role, permissionKeys);
```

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
- La lectura de los permisos vigentes y la escritura van en la misma transacción. Si no, una clave retirada entre ambas volvería a añadirse como si se conservara.

### Actor restringido a empresas

Los roles valen en todas las empresas de cada membresía, así que el alcance de empresa cuenta como parte del ámbito (contracts/API.md §11.5; interino hasta D-11). Un actor restringido:

- solo asigna o revoca roles a membresías restringidas cuyas empresas estén todas entre las suyas; cualquier otra responde `404 NOT_FOUND`, igual que si no existiera;
- no crea, edita ni elimina roles, ni cambia sus permisos, tampoco para quitarlos: `422 RBAC_PRIVILEGE_ESCALATION`.

### Orden al asignar o revocar

Una respuesta distinta de `404` revela que la membresía existe, así que el alcance se comprueba antes que nada:

1. Leer el rol y la membresía con el tenant del actor. Si falta alguno, `new AppException('NOT_FOUND')`, sin otro mensaje ni `details`.
2. Llamar a `assertCanAssignRole` o `assertCanRevokeRole`. Comprueban primero el tenant y la empresa (`404`) y después el ámbito y los permisos (`422`).
3. Solo entonces, lo demás: si la asignación ya existía (`200`), si ya no existe (`204`) o si es el último administrador (`409`).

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
