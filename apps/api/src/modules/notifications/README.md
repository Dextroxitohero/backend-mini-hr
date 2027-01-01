# 07-notifications (API)

## Registro de mensajes: `/api/v1/notifications/messages`

Lista, detalle y reintento (contracts/API.md §12.2), en `messages/`. El puerto, el envío y las reglas del reintento están en `@app/notifications` (`libs/notifications/README.md`).

**En runtime, una petición con sesión y permiso responde `503`** hasta que haya persistencia (ADR-009): `UnavailableMessageStore`. La API tampoco se conecta a la cola `email` (`UnavailableEmailJobQueue`). Al añadir la persistencia hay que registrar aquí la cola con `emailJobOptions`, proveer `EmailQueueProducer` (con la cola y su DLQ) como `EmailJobQueue` y añadir `emailQueueConfigSchema` a la configuración de la API.

### Orden de las comprobaciones

| Paso | Respuesta                                                                                                                                             |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Sesión `401`; permiso `403`: `notifications:read`, o `notifications:retry` para reintentar. Son permisos de tenant: plataforma y `self` reciben `403` |
| 2    | Consulta inválida `400`, con todos los errores. Un id que no es un UUID `404`                                                                         |
| 3    | Lectura: `503` sin persistencia                                                                                                                       |
| 4    | No existe, es de otro tenant o de una empresa fuera del alcance: `404`                                                                                |
| 5    | Solo al reintentar: `409 CONFLICT` si no es reintentable; `503` si falla la cola                                                                      |

- **Empresas:** una membresía restringida solo ve los mensajes de sus empresas; no los de todo el tenant (`companyId: null`).
- **Reintento:** no lee el cuerpo ni `Idempotency-Key`. La clave la genera el servidor.
- **Respuesta:** solo los campos de §12.1. El destino se enmascara otra vez al responder. El motivo del fallo y el proveedor no salen: no están en el contrato.
- **Consulta:** `limit` fuera de 1–100 → `out_of_range`; `status`, `channel`, `eventType`, `sort` o `cursor` no válidos → `invalid`. Los parámetros desconocidos se ignoran. Un cursor vale con el `sort` con que se emitió.

Los permisos están en `notifications.permissions.ts` y se registran en `ApiModule`.

## Preferencias propias: `/api/v1/notification-preferences`

`GET` y `PUT` (contracts/API.md §12.2), en `preferences/`. Solo exigen sesión: cada usuario gestiona las suyas en su tenant. El catálogo de eventos, el puerto y las reglas están en `@app/notifications`, porque también los usará quien encole mensajes.

**En runtime, una petición con sesión responde `503 SERVICE_UNAVAILABLE`** hasta que haya persistencia (ADR-009). Hoy ninguna llega ahí: sin auth (ADR-004), el guard responde antes `401`. `NotificationsModule` registra `UnavailablePreferenceStore`; el adaptador en memoria está dentro de `notification-preferences.controller.spec.ts`.

### Orden de las comprobaciones

| Paso | Respuesta                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------ |
| 1    | Sesión: `401`. Un contexto de plataforma responde `403`: las preferencias son de un tenant                         |
| 2    | Entrada inválida: `400 VALIDATION_FAILED`, con todos los errores                                                   |
| 3    | Algún tipo crítico desactivado: `422 NOTIFICATIONS_CRITICAL_PREFERENCE`, sin guardar nada del lote                 |
| 4    | Guardar y leer: `503` sin persistencia, o `404` si el adaptador devuelve un registro ajeno (no debería: ya filtra) |

Enviar un crítico con `allowed: true` es válido. Un registro guardado que desactive un crítico no tiene efecto.

### Dueño

`preferenceOwnerOf` toma `tenantId` y `userId` del contexto de la sesión. Un `tenantId` o `userId` en el cuerpo es un `400` (`unknown_field`), y las cabeceras no se leen.

### Errores de validación

`details` usa los `issue` de contracts/API.md §11.4. Los de la lista llevan `field: "items"`; los de un elemento añaden `index` y, si procede, `property`:

```json
{ "field": "items", "issue": "invalid", "index": 0, "property": "eventType" }
```

| `issue`         | Cuándo                                                                              |
| --------------- | ----------------------------------------------------------------------------------- |
| `required`      | Falta `items` o una propiedad de un elemento                                        |
| `invalid_type`  | Tipo incorrecto                                                                     |
| `blank`         | Lista vacía                                                                         |
| `too_long`      | Más elementos que combinaciones hay en el catálogo (4). No se revisan los elementos |
| `invalid`       | Evento o canal fuera del catálogo                                                   |
| `duplicate`     | Combinación repetida, aunque el valor coincida                                      |
| `unknown_field` | Campo no admitido, en el cuerpo o en un elemento. Solo se detallan los 20 primeros  |

## Mutaciones comprobadas (BE-07-006)

Son 36. Cada cambio, aplicado por separado, hace fallar al menos un test:

- **Críticos** (7)
  - `otp` no crítico
  - `password-recovery` no crítico
  - PUT: no comprobar los críticos
  - PUT: comprobarlos después de guardar
  - PUT: guardar el resto del lote
  - PUT: rechazar también un crítico activado
  - Aplicar un registro que desactiva un crítico
- **Preferencias** (5)
  - Desactivado por defecto
  - Ignorar lo guardado
  - No comparar el canal
  - PUT: devolver solo las indicadas
  - PUT: no guardar
- **Aislamiento** (6)
  - Sin segunda barrera de usuario
  - Sin segunda barrera de tenant
  - Tomar el usuario de `x-user-id`
  - Tomar el tenant de `x-tenant-id`
  - Plataforma sin `403`
  - Validar el cuerpo antes del `403`
- **Idempotencia** (1)
  - Adaptador de Jest: añadir en vez de sustituir
- **Validación** (8)
  - Admitir campos desconocidos en el cuerpo
  - Admitir campos desconocidos en un elemento
  - Admitir la lista vacía
  - Sin longitud máxima
  - Admitir combinaciones repetidas
  - No buscar el evento en el catálogo
  - Admitir `allowed` de cualquier tipo
  - Admitir `items` de cualquier tipo
- **Sesión y runtime** (5)
  - Rutas públicas
  - Exigir un permiso
  - Sin `no-store`
  - Runtime: responder vacío en vez de `503`
  - `ApiModule` sin el módulo
- **Consulta antes de encolar** (4)
  - Leer las preferencias también para un crítico
  - Permitir siempre
  - Permitir si la lectura falla
  - Decidir con cualquier tipo de evento

## Mutaciones comprobadas (BE-07-004)

Las de la API; el resto está en `libs/notifications/README.md`:

- **Alcance:** detalle o reintento sin `assertCanAccess`; lista sin la segunda barrera o sin filtrar por empresa; id sin comprobar.
- **Respuesta:** destino sin enmascarar; devolver el registro entero; `retryable` tal como está guardado; reintento con `201`; sin `no-store`.
- **Consulta:** cursor de otro orden; `limit` sin máximo; ignorar un filtro inválido; orden ascendente por defecto.
- **Permisos y runtime:** reintento con el permiso de lectura; `ApiModule` sin registrar los permisos; runtime vacío en vez de `503`.
- **`details`:** sin límite de `unknown_field`; límite por elemento y no por petición.
