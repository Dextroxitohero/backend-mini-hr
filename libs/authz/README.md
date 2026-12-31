# `@app/authz`

Catálogo central de permisos, contexto de autorización y guard de rutas (05-rbac, ADR-008).

## Proteger una ruta

`PermissionsGuard` es global (lo registra `RbacModule`) y deniega por defecto: cada método de un controller declara su acceso o responde `403`. Los decorators solo se aplican a métodos, no a la clase, y una sola vez: declararlo dos veces en el mismo método impide cargar la clase, aunque haya otro decorador en medio.

| Decorador                                                                                    | Acceso                                                                                                         |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@RequirePermissions('roles:read', 'audit:read')`                                            | Exige **todos** los permisos                                                                                   |
| `@RequirePermissions({ tenant: 'permissions:read', platform: 'platform-permissions:read' })` | Exige los del ámbito del contexto activo; admite una lista por ámbito. Un ámbito que no aparece responde `403` |
| `@RequireSession()`                                                                          | Exige sesión con un contexto válido, sin ningún permiso. Solo para lo que cualquiera puede ver de sí mismo     |
| `@Public()`                                                                                  | Sin sesión ni permisos                                                                                         |

Cada contexto solo puede usar permisos de sus ámbitos, aunque declare otros:

| Contexto   | Ámbitos de permiso          |
| ---------- | --------------------------- |
| `platform` | `platform`                  |
| `tenant`   | `tenant`, `company`, `self` |
| `self`     | `self`                      |

Sin sesión, el guard responde `401`; sin permiso o con un contexto fuera de tipo, `403`. Ambas respuestas llevan `Cache-Control: no-store`.

El contexto sale de `AUTHORIZATION_CONTEXT_PROVIDER` (ver «Permisos efectivos»), nunca de datos que declare el cliente. El controller lo recibe con `@CurrentAuthorization()` y no debe pedirlo de nuevo.

### Qué garantiza el test de rutas

Una ruta montada en el adaptador HTTP o con `app.use` no pasa por los guards. `apps/api/src/api.module.spec.ts` arranca `ApiModule` con `configureHttpApp` en cada valor de `NODE_ENV` que admite la configuración, recorre el router de Express y falla si:

- una ruta no lleva decorador, salvo `GET /api/v1/openapi.json`, la única montada en el adaptador, que en `production` no debe existir;
- hay una ruta `@Public` distinta de `/health` y `/ready`;
- hay una ruta `@RequireSession` distinta de `GET /api/v1/permissions/effective`;
- las capas sin ruta (`app.use`, middleware de Nest) no son exactamente las de la lista cerrada del test, en ese orden y montadas en `/`. Añadir una capa exige añadirla a la lista y justificarla.

En cada entorno vuelve a cargar todos los módulos con ese `NODE_ENV` en el proceso, así que también detecta una capa condicionada por una constante que lo lea al importar.

No cubre lo que se monte fuera de `ApiModule` y `configureHttpApp` (por ejemplo, en `main.ts` o en el servidor HTTP de Node), ni lo que haga por dentro una capa de la lista. Tampoco detecta una capa que copie literalmente el código de una de la lista: varias se reconocen por su código fuente, no por identidad.

## Permisos efectivos

En runtime, el contexto de cada petición se calcula en el servidor:

1. `AuthorizationIdentityProvider` da la identidad de la sesión: usuario, membresía, ámbito, tenant y alcance de empresa. No lleva permisos.
2. `RoleAssignmentReadRepository` y `RoleReadRepository` leen los roles de esa membresía. Todos sus métodos exigen el `tenantId`; `null` lee solo los datos de plataforma.
3. `resolveEffectivePermissions` une los permisos de los roles activos del mismo ámbito y tenant. Descarta las claves que no están en el catálogo o que no valen en el contexto. En `roles` quedan los que aportan al menos un permiso efectivo.

`GET /api/v1/permissions/effective` devuelve ese contexto con la forma de contracts/API.md §11.1, que da `toPublicAuthorizationContext`.

Los adaptadores que registra hoy `AuthzModule.forRoot` no conceden nada:

| Puerto                                                | Adaptador actual                         | Efecto en una ruta protegida                                   |
| ----------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------- |
| `AuthorizationIdentityProvider`                       | `NoSessionAuthorizationIdentityProvider` | `401`, hasta que haya auth (ADR-004)                           |
| `RoleReadRepository` y `RoleAssignmentReadRepository` | `UnavailableRoleRepository`              | `503` si hubiera sesión, hasta que haya persistencia (ADR-005) |

Los adaptadores reales los sustituyen en `AuthzModule.forRoot`. Los que guardan datos en memoria solo existen dentro de los `*.spec.ts`.

### Alcance de empresa

La identidad y el contexto interno dicen siempre si hay restricción (`companyAccess`, contracts/API.md §11.5):

| `companyAccess`                               | Alcance                                                     | `companyIds` público |
| --------------------------------------------- | ----------------------------------------------------------- | -------------------- |
| `{ kind: 'unrestricted' }`                    | Todo el tenant; en plataforma, no aplica                    | `[]`                 |
| `{ kind: 'restricted', companyIds: ['e-1'] }` | Solo esas empresas                                          | `['e-1']`            |
| `{ kind: 'restricted', companyIds: [] }`      | Inválido: `403` en toda ruta protegida, antes de leer roles | Nunca se expone      |

Si una membresía restringida se queda sin empresas, el adaptador devuelve `restricted` con la lista vacía, nunca `unrestricted`. El servidor decide con `companyAccess`; el `companyIds` público es solo para responder.

Los roles valen en todas las empresas de la membresía: no se puede tener un rol en una empresa y otro distinto en otra (§11.5).

## Comprobar un recurso

El guard no conoce el recurso, así que lo comprueba el caso de uso después de cargarlo:

```ts
const document = await this.documents.findById(context.tenantId, documentId);
this.policy.assertCanAccess(context, 'documents:read', document);
```

`policy` es `AccessPolicy`. `assertCanAccess` responde (contracts/API.md §11.5):

| Caso                                                                                      | Respuesta       |
| ----------------------------------------------------------------------------------------- | --------------- |
| Falta el permiso, exista o no el recurso                                                  | `403 FORBIDDEN` |
| El recurso no existe, o es de otro tenant, de otra empresa o, con `self`, de otro usuario | `404 NOT_FOUND` |

- El `404` es el mismo en todos los casos, para no revelar que el recurso existe, tampoco dentro del mismo tenant. No respondas `403` cuando `can` falle por el recurso.
- El repositorio exige el tenant al buscar; `assertCanAccess` es la segunda barrera.
- `assertSameTenant` **solo comprueba el tenant**, no la empresa ni el dueño.

`can(context, permission, resource)` devuelve un booleano, para cuando solo hace falta saberlo. Exige el permiso y además:

| Comprobación | Regla                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------- |
| Tenant       | `resource.tenantId` es el del contexto                                                                              |
| Empresa      | Si el contexto está restringido, `resource.companyId` es una de sus empresas. Un recurso sin empresa se deniega     |
| Dueño        | Con un permiso de ámbito `self`, `resource.ownerUserId` es `context.userId`, aunque el contexto activo sea `tenant` |

Sin el tercer argumento solo comprueba el permiso, igual que el guard. Con `undefined` o `null` como recurso, deniega.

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
