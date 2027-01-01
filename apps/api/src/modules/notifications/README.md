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

## Auditoría (BE-12-002)

El reintento y el cambio de preferencias propias emiten un evento de `@app/audit` (contracts/API.md §13.1) con `recordContextAudit` de 05-rbac. En runtime, `AuditSink` es `LogAuditSink`.

| `action`                         | `resourceId`                                | `companyId`    | `changes`                                                                  |
| -------------------------------- | ------------------------------------------- | -------------- | -------------------------------------------------------------------------- |
| `notification-message.retry`     | Id del mensaje                              | La del mensaje |                                                                            |
| `notification-preference.update` | `userId` del dueño; `null` desde plataforma | `null`         | `<eventType>.<channel>.allowed` con `updated`, sin decir si se activó o no |

| `reason`                  | Cuándo                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `permission_missing`      | Reintentar sin `notifications:retry`. Lo audita el guard, con `companyId: null`: no lee el mensaje                  |
| `actor_scope_not_allowed` | Desde plataforma, o reintentar con un contexto `self`                                                               |
| `company_not_held`        | El mensaje es de una empresa fuera del alcance, o de todo el tenant                                                 |
| `out_of_scope`            | El adaptador devolvió un dato de otro tenant o usuario (no debería: ya filtra)                                      |
| `not_retryable`           | Cualquier `409` del reintento: su estado, otro en curso, sin datos o secretos, o el destinatario desactivó ese tipo |
| `critical_preference`     | Desactivar un tipo crítico                                                                                          |

- **Solo lo que cambia:** se comparan las preferencias efectivas antes y después, que `save` devuelve de la misma transacción. Guardar lo que ya valía, aunque no hubiera registro, no emite ningún evento.
- **Sin evento:** lecturas, `400`, `401`, `503`, un mensaje que el repositorio no encuentra (también si es de otro tenant: no se distinguen) y un contexto inválido, que deja un aviso en el log.
- **Cola caída al reintentar:** un `503` no es una denegación ni un reintento hecho, así que no hay evento, aunque el mensaje cambie de clave.
- **`out_of_scope` en preferencias:** el `404` llega después de `save`, así que el cambio pudo guardarse.
- **Adaptador que no cumple el puerto:** si `save` no devuelve `before` o `after`, la respuesta es `500` y no hay evento: no es una denegación. El cambio pudo guardarse, y el error queda en el log.

## Avisos del proveedor: `POST /webhooks/email-provider`

Recibe los avisos de entrega de Resend (contracts/API.md §9 y §12.2), en `webhooks/`. La firma, la interpretación de los avisos y los puertos están en `@app/notifications` (`libs/notifications/README.md`).

**En runtime no cambia ningún mensaje** hasta que haya persistencia (ADR-009): todo aviso firmado es de un mensaje desconocido, así que responde `503` durante 15 min y después `204`, y no se guarda (`unsaved-webhook-stores.ts`). Al añadir la persistencia hay que sustituir los dos adaptadores a la vez que `UnavailableMessageStore`.

### Orden de las comprobaciones

| Paso | Respuesta                                                                                                                                                                           |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Cuerpo de más de 64 KiB: `413`. Comprimido: `415`                                                                                                                                   |
| 2    | Sin `EMAIL_WEBHOOK_SECRET`: `503`, con cualquier firma                                                                                                                              |
| 3    | Firma ausente, inválida, caducada o futura: el mismo `401`, sin decir el motivo                                                                                                     |
| 4    | Aviso repetido, que no cambia ningún estado, de un mensaje desconocido o con una transición no válida: `204`, sin cambios. Si el mensaje es desconocido y el aviso, reciente: `503` |
| 5    | Falla el registro: `503`, y Resend lo reintenta                                                                                                                                     |
| 6    | Cambia el estado del mensaje: `204`                                                                                                                                                 |

### Decisiones

- **Ruta pública:** es la única con `@Public()` que no es operativa; la autentica la firma. `api.module.spec.ts` compara la lista exacta de rutas públicas y de capas montadas, así que otro `/webhooks/*` público, sin declarar o montado con `app.use` hace fallar los tests.
- **Gateway:** reenvía solo esta ruta exacta (`PROXIED_WEBHOOKS`), sin la query. Cualquier otro `/webhooks/*` responde `404` sin llegar a la API. Un webhook nuevo se añade en `PROXIED_WEBHOOKS`, en `UNVERSIONED_ROUTES` y en la lista del test.
- **Bytes recibidos:** `useEmailWebhookRawBody` los deja en `req.body` antes que el parser JSON de Nest, y solo en esta ruta. El JSON se interpreta después de comprobar la firma. Si no llega un `Buffer`, responde `401`.
- **Sin secreto, `503` en vez de no arrancar,** también en `production`: el resto de la API no depende de Resend, que aún no tiene cuenta (D-4). La API avisa en el log al arrancar. Con `503`, Resend reintenta durante unas 28 h y el aviso no se pierde si el secreto se configura a tiempo. Un secreto mal formado sí impide arrancar.
- **`401` con el envelope común** (§5): es idéntico en todos los casos. El motivo solo queda en el log.
- **Mensaje desconocido, `503` o `204` según `created_at`:** el aviso puede llegar antes de que el Worker guarde el id del proveedor. Con menos de 15 min (`UNKNOWN_MESSAGE_RETRY_MS`) responde `503` y Resend lo reintenta. Con 15 min o más, o sin un `created_at` válido, responde `204`. Uno más de 5 min en el futuro (`MAX_EVENT_CLOCK_SKEW_MS`) no es válido. En ningún caso se guarda la clave. No se usa `svix-timestamp` porque es nuevo en cada reintento: el aviso nunca sería antiguo.
- **Límite por IP:** lo aplica el Gateway (`GATEWAY_WEBHOOK_RATE_LIMIT`, 600 por minuto por defecto). Por encima responde `429` con `Retry-After` sin llegar a la API, y Resend lo reintenta. Cada réplica lleva su cuenta, en memoria.
- **Log de rechazos muestreado:** una línea `warn` por motivo y minuto en cada réplica; `omitted` dice cuántos se callaron desde la anterior. El muestreo no alcanza al log de acceso general, que sigue escribiendo una línea `info` por petición: una en el Gateway y otra en la API (un `429` no llega a la API y solo deja la del Gateway). Queda fuera de alcance: es igual en todas las rutas y cambiarlo es una decisión para todo el log de acceso; aquí lo acota el límite por IP. Los `503` de la ruta no añaden el `error` del filtro global: quien los lanza ya registró el motivo.
- **Log:** id del aviso, tipo y resultado. De una petición rechazada, solo el resultado, porque su id no está verificado. Nunca el cuerpo, la dirección, el id del mensaje en Resend ni las cabeceras de firma.

| `result`                                                       | Significado                                                                  |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `applied`                                                      | El mensaje cambió de estado                                                  |
| `repeated`                                                     | Ya se había atendido                                                         |
| `ignored_event`                                                | Ese tipo no cambia ningún estado, o no se entiende                           |
| `early_event`                                                  | Ningún mensaje tiene aún ese id del proveedor, y el aviso es reciente: `503` |
| `unknown_message`                                              | Lo mismo, con un aviso antiguo o sin hora válida: `204`                      |
| `invalid_transition`                                           | El estado del mensaje no admite el cambio                                    |
| `error`                                                        | Falló el registro: `503`                                                     |
| `no_secret`                                                    | Falta `EMAIL_WEBHOOK_SECRET`: `503`                                          |
| `signature_missing`, `signature_expired`, `signature_mismatch` | Firma ausente o mal formada, fuera de la ventana de 5 min, o no válida       |

### Configurar el webhook en Resend

URL `https://<gateway>/webhooks/email-provider`, con los eventos `email.delivered`, `email.bounced`, `email.failed` y `email.suppressed`. El «Signing Secret» va en `EMAIL_WEBHOOK_SECRET`.

## Mutaciones comprobadas (BE-07-011-FIX)

Son 7. Cada cambio, aplicado por separado, hace fallar al menos un test:

- **Webhook, Q-2** (3): medir `data.created_at`; filtro que captura todo; `503` a un aviso reciente ya atendido.
- **`429` del Gateway, Q-3** (4): no descartar el cuerpo; descartarlo sin tope; cerrar siempre la conexión; contar solo los `POST`. Node ya lee lo que falte del cuerpo al responder; lo que añade `discardUnusedBody` es el tope.

## Mutaciones comprobadas (BE-07-011)

Son 51, con las de `libs/notifications`, el Worker y el Gateway. Cada cambio, aplicado por separado, hace fallar al menos un test:

- **Mensaje desconocido, M-1** (7): siempre `204`; siempre `503`; 15 min justos como reciente; futuro sin límite; +5 min justos como no válido; sin hora como reciente; guardar la clave con `503`.
- **Límite del Gateway, L-5** (7): sin límite; uno de más; una cuenta común; aplicarlo a todas las rutas; sin `Retry-After`; memoria sin tope; IPv6 completa en vez del /64.
- **Log de rechazos, L-5** (3): sin muestreo; callar siempre; dejar el `error` del filtro global.
- **Replay tras un descarte fallido, F-1** (3): no descartar `retryOf`; reintentar aunque no se pueda descartar; Worker que lo intenta una sola vez.
- **Reintentos solapados, F-2** (3): no comparar `failureReason`; no comprobar la clave repetida; dar por bueno su job fallido.
- **Dirección de un correo enviado, F-6** (6): conservarla al completar; leer el estado de los datos ya borrados; repaso que la deja, o que la borra de un fallido; rebote reintentable; reintentar un job enviado.
- **Nombres** (6): admitir U+061C, U+200E/F o U+2066–U+2069; solo caracteres invisibles; una IPv4; un dominio con emoji.
- **Valor sobrante heredado** (1): `in` en vez de `Object.hasOwn`.
- **L-4 de BE-07-004 y F-5** (5): error original, o su mensaje, en el log al encolar; error original al leer la cola; id en mayúsculas sin normalizar; `sentAt` con la hora actual.
- **Firma, L-1** (3): sin distinguir mayúsculas; comparar solo 20 bytes; firmar el cuerpo pasado por UTF-8.
- **Webhook, L-2** (2): guardar la clave solo si el mensaje cambió; leer en crudo todo `/webhooks*`.
- **Preferencias, L-1 a L-3 de BE-07-006** (3): repetida con otro valor; máximo excluido; ignorar el canal.
- **Matriz** (2): cuota reintentable; `jobId` sin el tenant.

## Mutaciones comprobadas (BE-07-005)

Son 78. Cada cambio, aplicado por separado, hace fallar al menos un test:

- **Firma válida, inválida y cuerpo modificado** (11): aceptar sin comparar; no firmar el id, la hora o el cuerpo; clave sin decodificar o con el prefijo; aceptar otra versión; comparar sin igualar longitudes; `204` con firma inválida; atender sin verificar; motivo en la respuesta.
- **Varias firmas** (3): mirar solo la primera o solo la última; exigir todas.
- **Caducada y futura** (5): sin ventana; admitir futuras; admitir caducadas; 301 s; límite exclusivo.
- **Ausente** (3): id con punto; id u hora sin comprobar.
- **Ruta** (5): `200`; sin `no-store`; con sesión; bajo `/api/v1` y en el OpenAPI; clave visible al inspeccionar.
- **Sin secreto** (5): `204`; `401`; verificar con una clave vacía; sin aviso al arrancar; `ApiModule` sin pasarlo.
- **Tamaño y bytes** (7): sin raw body; en todas las rutas; un byte más de límite; límite por defecto de Express; descomprimir; distinguir mayúsculas o la barra final.
- **Evento repetido** (6): no consultar; no guardar; guardar por mensaje; guardar antes de aplicar; guardar uno desconocido; fallo del registro como `204`.
- **Transición inválida** (5): `delivered` desde cualquier estado; `failed` desde `delivered`, o solo desde `sent`; hora de recepción en vez de la del aviso; hora sin zona.
- **Rebote y tipo de evento** (10, comprobadas entonces): siempre o nunca reintentable; por contenido, con secretos o de plantilla desconocida reintentable; `409` al reintentarlo; `complained` o `delivery_delayed` como fallo; `failed` reintentable; JSON roto que lanza. Desde BE-07-011 ningún rebote es reintentable.
- **Mensaje desconocido y tenant** (2): tomar el tenant del cuerpo; buscar con otro proveedor.
- **Log** (5): cuerpo; id del proveedor; error original; tipo sin comprobar; id sin verificar.
- **Runtime** (2): `503`; dar todo por repetido.
- **Configuración** (3): clave corta; base64 sin comprobar; valor en el error.
- **Gateway y rutas públicas** (6): no reenviar; reenviar todo `/webhooks/*`; reenviar la query; otra ruta `/webhooks/*` pública, sin declarar o montada con `app.use`.

Ningún test detecta que la comparación deje de ser en tiempo constante (`timingSafeEqual`): hay que mirarlo al revisar.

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
