# `@app/authz`

Catálogo central de permisos y puerto del contexto de autorización (05-rbac, ADR-008).

## Registrar los permisos de un módulo

Hay un solo catálogo por aplicación, y se registra una sola vez.

1. El módulo exporta su lista, por ejemplo en `apps/api/src/modules/widgets/widgets.permissions.ts`:

   ```ts
   import type { PermissionDefinition } from '@app/authz';

   export const WIDGETS_PERMISSIONS: readonly PermissionDefinition[] = [
     { key: 'widgets:read', scope: 'company', description: 'Ver widgets' },
   ];
   ```

2. La lista se añade a la única llamada, en `apps/api/src/api.module.ts`:

   ```ts
   RbacModule.forRoot({ permissions: [WIDGETS_PERMISSIONS] });
   ```

`RbacModule.forRoot()` ya importa `AuthzModule.forRoot()` e incluye los permisos de 05-rbac. `AuthzModule` es global, así que los demás módulos inyectan `PermissionCatalog` sin importar nada.

## Qué impide arrancar

- Registrar `AuthzModule` más de una vez: dos `forRoot`, `RbacModule.forRoot()` junto a `AuthzModule.forRoot()`, o importar además `AuthzModule` sin `forRoot`.
- Una clave repetida, aunque cambie el `scope`.
- Una clave que no sea un `string` con el formato `<recurso-en-kebab-case>:<acción>`, un `scope` desconocido o una descripción vacía.
- Un recurso `platform-*` con otro `scope`, o `scope: 'platform'` sin ese prefijo.
- Un recurso de plataforma que no esté permitido (sección siguiente).

## Recursos de plataforma

La plataforma no accede a expedientes médicos ni a datos sensibles de los tenants (regla 3 de 05-rbac). Hay dos barreras:

1. **Lista cerrada:** `PLATFORM_RESOURCES` (`src/platform-resources.ts`). Añadir un recurso exige una revisión de la regla 3 (ADR-008 y spec 05-rbac).
2. **Nombres médicos reservados:** `src/sensitive-resources.ts`. Se rechazan aunque estén en la lista cerrada. La comparación ignora mayúsculas, el prefijo `platform-`, los guiones y el plural. `MEDICAL_RESOURCE_TERMS` se busca también dentro de nombres más largos; `MEDICAL_RESOURCE_NAMES` (`salud`, `health`), solo como nombre completo, para no bloquear `platform-health-checks`.
