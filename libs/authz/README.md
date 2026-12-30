# `@app/authz`

Catálogo central de permisos, contexto de autorización y guard de rutas (05-rbac, ADR-008).

## Proteger una ruta

`PermissionsGuard` es global (lo registra `RbacModule`) y deniega por defecto: cada método de un controller declara su acceso o responde `403`. Los decorators solo se aplican a métodos, no a la clase, y una sola vez: declararlo dos veces en el mismo método impide cargar la clase, aunque haya otro decorador en medio.

| Decorador                                                                                    | Acceso                                                                                                         |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@RequirePermissions('roles:read', 'audit:read')`                                            | Exige **todos** los permisos                                                                                   |
| `@RequirePermissions({ tenant: 'permissions:read', platform: 'platform-permissions:read' })` | Exige los del ámbito del contexto activo; admite una lista por ámbito. Un ámbito que no aparece responde `403` |
| `@Public()`                                                                                  | Sin sesión ni permisos                                                                                         |

Cada contexto solo puede usar permisos de sus ámbitos, aunque declare otros:

| Contexto   | Ámbitos de permiso          |
| ---------- | --------------------------- |
| `platform` | `platform`                  |
| `tenant`   | `tenant`, `company`, `self` |
| `self`     | `self`                      |

Sin sesión, el guard responde `401`; sin permiso o con un contexto fuera de tipo, `403`. Ambas respuestas llevan `Cache-Control: no-store`.

El contexto sale de `AUTHORIZATION_CONTEXT_PROVIDER`, nunca de datos que declare el cliente. El controller lo recibe con `@CurrentAuthorization()` y no debe pedirlo de nuevo.

### Qué garantiza el test de rutas

Una ruta montada en el adaptador HTTP o con `app.use` no pasa por los guards. `apps/api/src/api.module.spec.ts` arranca `ApiModule` con `configureHttpApp`, recorre el router de Express y falla si:

- una ruta no lleva decorador, salvo `GET /api/v1/openapi.json`, la única montada en el adaptador;
- hay una ruta `@Public` distinta de `/health` y `/ready`;
- las capas sin ruta (`app.use`, middleware de Nest) no son exactamente las de la lista cerrada del test, en ese orden y montadas en `/`. Añadir una capa exige añadirla a la lista y justificarla.

No cubre lo que se monte fuera de `ApiModule` y `configureHttpApp` (por ejemplo, en `main.ts` o en el servidor HTTP de Node), ni lo que haga por dentro una capa de la lista.

## Recursos de otro tenant

El guard no conoce el recurso, así que lo comprueba el caso de uso después de cargarlo:

```ts
const role = await this.roles.findById(roleId);
assertSameTenant(context, role); // 404 si no existe o es de otro tenant
```

## Sustituir la evaluación (BE-05-004)

El guard pregunta a `PermissionEvaluator`. Hoy `ContextPermissionEvaluator` usa la función pura `hasPermissions` con los permisos que trae el contexto. El resolutor de permiso efectivo debe extender `PermissionEvaluator` y sustituir ese proveedor en `AuthzModule.forRoot`; el guard y los decorators no cambian.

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

- Registrar `AuthzModule` más de una vez: dos `forRoot`, `RbacModule.forRoot()` junto a `AuthzModule.forRoot()`, importar además `AuthzModule` sin `forRoot`, o hacerlo con una subclase.
- Que otro módulo provea `PermissionCatalog` por su cuenta.
- Un `@RequirePermissions` con un permiso que no esté en el catálogo o que ningún contexto de su ámbito pueda cumplir.
- Una clave repetida, aunque cambie el `scope`.
- Una clave que no sea un `string` con el formato `<recurso-en-kebab-case>:<acción>`, un `scope` desconocido o una descripción vacía.
- Un recurso `platform-*` con otro `scope`, o `scope: 'platform'` sin ese prefijo.
- Un recurso de plataforma que no esté permitido (sección siguiente).

## Recursos de plataforma

La plataforma no accede a expedientes médicos ni a datos sensibles de los tenants (regla 3 de 05-rbac). Hay dos barreras:

1. **Lista cerrada:** `PLATFORM_RESOURCES` (`src/platform-resources.ts`). Añadir un recurso exige una revisión de la regla 3 (ADR-008 y spec 05-rbac).
2. **Nombres médicos reservados:** `src/sensitive-resources.ts`. Se rechazan aunque estén en la lista cerrada. La comparación ignora mayúsculas, el prefijo `platform-`, los guiones y el plural. `MEDICAL_RESOURCE_TERMS` se busca también dentro de nombres más largos; `MEDICAL_RESOURCE_NAMES` (`salud`, `health`), solo como nombre completo, para no bloquear `platform-health-checks`.
