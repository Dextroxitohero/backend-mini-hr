# 05-rbac (API)

## Impedir el escalamiento de privilegios

Todo caso de uso que cree, edite o elimine un rol, cambie sus permisos o lo asigne llama a `RoleGrantAuthorizer` antes de escribir:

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

- Son síncronos: lanzan `AppException` o no devuelven nada.
- No comprueban el permiso de la ruta (lo hace `@RequirePermissions`) ni si el rol es de sistema.
- `role` y `membership` se leen del repositorio, nunca del cuerpo de la petición.
- La lectura de los permisos vigentes y la escritura van en la misma transacción. Si no, una clave retirada entre ambas volvería a añadirse como si se conservara.

Las reglas están en `domain/role-grant.policy.ts`, como funciones puras. Viven aquí y no en `libs/authz` porque solo las usa este módulo: la librería decide si alguien **accede**; esto, si puede **otorgar**.

Los códigos `RBAC_*` se definen solo en `domain/rbac-errors.ts` y se lanzan con `rbacException(code, details?)`.

## Auditoría

`AuditSink` es el puerto de auditoría hasta que exista 12-audit. En runtime es `LogAuditSink`, que escribe una línea en el log estructurado. Cada denegación registra quién, qué, sobre qué recurso y el motivo, sin claves de permiso.

El registro no se espera. Si falla, se anota en el log y la operación sigue denegada.
