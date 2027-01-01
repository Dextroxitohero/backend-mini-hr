# `@app/notifications`

Envío de correo por un puerto desacoplado del proveedor (BE-07-001), cola `email` con reintentos (BE-07-002), plantillas en código (BE-07-003), registro de mensajes con reintento manual (BE-07-004) y avisos de entrega del proveedor (BE-07-005).

## Enviar un correo

Los demás módulos usan solo `NotificationSender`, que exporta `NotificationsModule` de la API. Todavía no lo llama nadie.

```ts
const outcome = await sender.send({
  tenantId, // Del contexto del servidor
  companyId, // Opcional: empresa a la que pertenece el mensaje
  userId, // null si el destinatario aún no tiene cuenta
  to,
  eventType: 'otp',
  variables: { firstName },
  secrets: { otp },
  expiresAt: otpExpiresAt, // Obligatorio con secrets
});
```

| Paso                                                                | Si no se cumple                                                                                                                   |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1. Valida los datos, los valores de la plantilla y la fecha límite  | `EmailSendError`; no se guarda nada                                                                                               |
| 2. Consulta `isDeliveryAllowed`; un tipo crítico pasa siempre       | `{ status: 'suppressed' }`; si no se puede leer, el error se propaga                                                              |
| 3. Registra el mensaje `queued`, con un UUID que genera el servidor | El error se propaga y no se encola                                                                                                |
| 4. Encola                                                           | El mensaje pasa a `failed` (`enqueue_failed`, no reintentable) y lanza `SERVICE_UNAVAILABLE`, salvo que el job sí esté en la cola |

Con `userId: null` no hay preferencias que consultar: solo es para quien aún no tiene cuenta. El módulo que envía no puede indicar el id ni la clave idempotente.

## Registro de mensajes (BE-07-004)

`MessageRepository` guarda solo metadatos: canal, evento, plantilla y versión, destino **enmascarado**, estado, intentos, proveedor, id externo y fechas. El tipo no tiene campo para el cuerpo, las variables, los secretos ni la dirección completa. La dirección completa solo está en el job de Redis: se borra al enviarse, y si falla sigue ahí y en la DLQ (ver «Retención de la DLQ»), de donde la toma un reintento.

```
queued → sent → delivered
sent   → failed            (aviso del proveedor: rebote, fallo o supresión)
queued → failed → queued   (reintento manual, si retryable)
         failed → sent     (replay desde la DLQ)
```

`transition` es una única escritura condicional por `(tenantId, idempotencyKey)` y estado de origen. Un aviso repetido, o de un envío que un reintento ya sustituyó, no cambia nada. `delivered` y el paso de `sent` a `failed` los escribe el webhook (ver «Avisos del proveedor»).

### Estado desde el Worker

`EmailProcessor` escribe el estado con `MessageStatusWriter` después de cada evento, con tres intentos (esperas de 250 ms y 1 s):

| Evento                     | Estado                                                             |
| -------------------------- | ------------------------------------------------------------------ |
| Enviado                    | `sent`, con `provider`, `providerMessageId`, `sentAt` y `attempts` |
| Falló y queda otro intento | Sigue `queued`; actualiza `attempts`                               |
| Fallo definitivo           | `failed`, con el `code` del error y `attempts`                     |
| Adaptador nulo             | `failed`, `retryable: false`, `provider_unavailable`               |

`retryable` es el del error, salvo si el correo llevaba secretos: ya se borraron, así que siempre es `false`.

- **En runtime no se guarda nada:** `DiscardingMessageStatusWriter` descarta el estado hasta que haya persistencia (ADR-009). El envío no cambia, y el resultado queda en los logs, en el job y en la DLQ.
- **Si no se puede guardar,** se registra un `error` y el correo no se reenvía: el mensaje queda `queued` aunque se haya enviado. Lo mismo ocurre si el Worker cae entre el envío y la escritura. No hay conciliación.

### Reintento

`NotificationSender.retry` vuelve a encolar un mensaje `failed` y `retryable` con **otra** clave idempotente y el plazo por defecto. El id del mensaje no cambia y `attempts` vuelve a 0. Responde `CONFLICT` si:

- su estado no lo permite, u otro reintento se adelantó;
- el job ya no está en la cola (los fallidos se conservan 14 días, o `EMAIL_DLQ_RETENTION_DAYS` si es menos);
- su job no falló: aún puede enviarse, o ya se envió;
- rebotó: su job terminó bien y ya no conserva la dirección;
- llevaba secretos: hay que pedir otro código o enlace;
- sus datos ya no valen para la plantilla, o el usuario desactivó ese tipo después.

La clave nueva se guarda en el registro **antes** de encolar y no se deshace, así que el resultado del envío siempre encuentra su mensaje. `retryOf` guarda la del envío sustituido. Si `enqueue` falla:

| ¿Está el job en la cola? | Resultado                                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sí                       | Solo se perdió la respuesta: el reintento sigue como si nada                                                                                                      |
| No, o no se puede saber  | `SERVICE_UNAVAILABLE`; el mensaje queda `failed`, reintentable, con la clave nueva (`enqueue_failed`). Si el job sí llegó, el Worker lo pasa a `sent` al enviarlo |

El siguiente reintento de un `enqueue_failed` busca primero el job de esa clave. Si existe, no encola otro: `CONFLICT`, salvo que haya fallado. Si no existe, toma los datos del job de `retryOf` y repite la misma clave; BullMQ no crea dos jobs con ella.

**Reintentos solapados:** el mensaje solo vuelve a `queued` si conserva el motivo del fallo (`failureReason`) que leyó quien reintenta; si otro se adelantó, `CONFLICT`. Además, al repetir una clave se comprueba que su job no haya fallado ya, porque BullMQ no crearía otro y el mensaje quedaría `queued` para siempre: vuelve a `failed` (`enqueue_failed`, reintentable), responde `CONFLICT` y el siguiente reintento usa otra clave.

Después de encolar se descartan el job sustituido y su entrada de la DLQ: un `replay` posterior falla con «El job no está en la DLQ» y no repite el correo. Si no se pudo descartar, o no se sabía si el reintento había llegado, se repite en dos momentos:

- **Al enviarlo,** lo descarta el Worker, con tres intentos.
- **Al volver a reintentar,** se descarta antes de sustituir `retryOf`. Si tampoco se puede, `SERVICE_UNAVAILABLE` y el mensaje no cambia: así nunca queda sin descartar un envío que `retryOf` ya no señale.

Hasta entonces no hay que hacer `replay` de esa entrada. Si también fallan los tres intentos del Worker, queda un `error` en el log («No se pudo descartar el envío anterior») y hay que descartarla a mano.

**Caso sin resolver, requisito de la conciliación de DB-07 (Q-1 de BE-07-011):** un reintento puede repetir un correo ya enviado si coinciden tres cosas:

1. Al reintentar se pierde la respuesta de Redis y tampoco se puede leer la cola: el mensaje queda `failed` (`enqueue_failed`), aunque el job sí llegó.
2. El Worker envía ese job, pero no logra guardar `sent` en ninguno de sus tres intentos. Tampoco descarta el envío de `retryOf`.
3. Nadie vuelve a reintentar hasta que se borra el job completado (24 h). El siguiente reintento ya no lo encuentra, toma los datos de `retryOf` y envía otro correo.

Hoy no puede ocurrir, porque no hay persistencia. La conciliación de DB-07 debe pasar a `sent` los mensajes cuyo job se completó, también los `enqueue_failed`, **antes** de que ese job se borre. Mientras no pueda comprobarlo, no debe permitir el reintento.

El Worker no puede descartar `retryOf` por su cuenta: solo lo conoce por el registro que devuelve la escritura que falló, y el job no lo lleva. Añadirlo al job cambia su formato, el productor y `NotificationSender`. Si DB-07 opta por ello, debe admitir los jobs ya encolados sin ese dato.

**Un rebote no se puede reintentar** hasta DB-07, ni siquiera uno temporal: al enviar se borra la dirección del job, y el registro solo la tiene enmascarada. Cuando exista `mensajes.direccion_destino`, el reintento podrá tomarla de ahí y los rebotes temporales volverán a ser reintentables. Mientras tanto, el módulo que envió el correo debe enviar otro.

Tras un error que no aclara si el correo salió (`timeout`, `unexpected`), un reintento puede duplicarlo, porque la clave es otra.

## Avisos del proveedor (BE-07-005)

La ruta, las respuestas y el log están en `apps/api/src/modules/notifications/README.md`.

### Firma

`WebhookSignatureVerifier` comprueba la firma de Svix, que usa Resend: HMAC-SHA256 de `<svix-id>.<svix-timestamp>.<cuerpo>`, con la parte en base64 de `whsec_…` como clave.

- **Cuerpo:** los bytes recibidos. Volver a serializar el JSON cambia la firma.
- **Varias firmas:** `svix-signature` lleva varias separadas por espacios mientras se rota el secreto. Basta con que una `v1` coincida; las demás versiones se ignoran.
- **Ventana:** ±5 min respecto al reloj del servidor, la tolerancia de las librerías de Svix. Cada reintento lleva su propia hora, así que no afecta a los avisos que tardan. Dentro de la ventana, una copia la detiene la idempotencia.
- **Comparación:** en tiempo constante (`timingSafeEqual`).

### Qué hace cada evento de Resend

| Evento                                                        | Cambio                                                    | `failureReason` | `retryable` |
| ------------------------------------------------------------- | --------------------------------------------------------- | --------------- | ----------- |
| `email.delivered`                                             | `sent → delivered`                                        | —               | —           |
| `email.bounced`                                               | `queued, sent → failed`                                   | `bounced`       | `false`     |
| `email.failed`                                                | `queued, sent → failed`                                   | `rejected`      | `false`     |
| `email.suppressed`                                            | `queued, sent → failed`                                   | `suppressed`    | `false`     |
| `email.sent`                                                  | Ninguno: lo escribe el Worker al enviar                   |                 |             |
| `email.delivery_delayed`                                      | Ninguno: Resend sigue intentándolo                        |                 |             |
| `email.complained`                                            | Ninguno: se entregó, y el destinatario lo marcó como spam |                 |             |
| `email.opened`, `email.clicked`, los demás y los desconocidos | Ninguno                                                   |                 |             |

Ningún fallo avisado por el proveedor es reintentable, tampoco un rebote temporal: el correo salió, así que su dirección ya se borró del job (ver «Reintento»).

Un cambio que la tabla no admite, como un rebote después de `delivered`, se ignora. `deliveredAt` es la hora del aviso (`created_at`), o la de recepción si no es válida.

### Cuándo ocurrió

`createdAt` es el `created_at` del cuerpo firmado, igual en todos los reintentos. La hora de la firma (`svix-timestamp`) es la de cada intento, así que no sirve para saber si un aviso es antiguo.

### De qué mensaje es

`ProviderMessageLocator` lo busca por el id del proveedor, el `email_id` del aviso ya verificado. Es la única lectura sin tenant, porque el aviso no lo trae. El tenant sale del mensaje encontrado, y el cambio va por `MessageStatusWriter.transition`, filtrado por él. Ningún otro dato del aviso se usa para localizarlo.

**Para DB-07:** `(provider, providerMessageId)` debe ser único entre todos los tenants, y con RLS esta búsqueda necesita una vía propia que no sea `BYPASSRLS`, por ejemplo una función que devuelva solo esa fila.

### Idempotencia

`ProcessedEventStore` guarda los avisos atendidos con la clave global `(provider, svix-id)`, sin tenant. El `svix-id` es el mismo en todos los reintentos y repeticiones de un aviso.

- **Se guarda después de aplicar el cambio:** si algo falla antes, el reintento lo repite en vez de perderlo. Dos copias a la vez no lo aplican dos veces, porque la transición es una escritura condicional.
- **No se guardan** los avisos que no cambian ningún estado ni los de un mensaje desconocido.
- **Retención:** el adaptador debe conservarlos al menos 28 h, lo que duran los reintentos de Resend. Una repetición manual posterior tampoco cambia nada si el estado ya no lo admite.

**Aviso adelantado:** el Worker guarda el id del proveedor después de enviar. Si el aviso llega antes, el mensaje aún es desconocido: durante los 15 min siguientes a `created_at` responde `503` y Resend lo reintenta. Después responde `204`, y se puede repetir a mano desde su panel. Si la escritura del Worker falló, el mensaje nunca se encuentra.

## Alerta de Worker caído

Sin ningún Worker en marcha no sale ningún correo y los secretos no se borran de Redis. Como un proceso caído no puede avisar, la señal es la **ausencia** de una clave:

```
EXISTS mini-hr:email:worker-heartbeat
```

`EmailWorkerHeartbeat` la escribe al arrancar y cada 30 s, y caduca a los 90 s. Su valor es el instante UTC del último latido. Solo se escribe si el Worker está consumiendo la cola, y es común a todas las réplicas.

**Cómo alertar:** el monitor consulta la clave cada minuto y avisa si falta en dos consultas seguidas. Un Worker caído se detecta así en unos 3,5 min como máximo. Para saber si hay correos esperando: `LLEN mini-hr:email:wait`. El monitor no está en este repositorio: hay que configurarlo al desplegar.

La señal no detecta que caiga solo una de varias réplicas ni que el proveedor falle; para esto último están los `error` del Worker y la DLQ.

## Cola

`NotificationSender` encola con `EmailQueueProducer`:

```ts
await new EmailQueueProducer(queue, {
  ttlMs: config.EMAIL_QUEUE_TTL_MS,
  deadLetter: new DeadLetterQueue(dlq), // Cola `email.dlq`
}).enqueue({
  idempotencyKey: messageId, // UUID v4 o v7
  to,
  template: 'otp',
  templateVersion: EMAIL_TEMPLATE_VERSIONS.otp,
  variables: { firstName },
  secrets: { otp },
  expiresAt: otpExpiresAt, // Instante UTC en que vence el código
});
```

`queue` es la cola `email`, registrada con `QueueModule.registerQueue({ name: EMAIL_QUEUE, jobOptions: emailJobOptions(policy) })`. Intentos y espera son opciones de la cola: toda app que encole debe registrarla así y añadir `emailQueueConfigSchema` a su configuración. Hoy solo lo hace el Worker.

### Datos del job

| Campo                                      | Por qué viaja                                                                                                                                                                 |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idempotencyKey`                           | UUID del mensaje. Con el tenant forma el `jobId` y la clave que recibe Resend. Va también en los datos porque un `replay` cambia el `jobId`, y el proveedor debe ver la misma |
| `to`                                       | El registro solo guarda el destino enmascarado. No aparece en logs ni errores; sí se conserva en la DLQ, para el `replay`, hasta que vence su retención                       |
| `template`, `templateVersion`, `variables` | Referencia y datos mínimos para generar el correo. La versión fija el contenido entre reintentos                                                                              |
| `secrets`                                  | OTP, tokens y enlaces que los lleven. Solo si la plantilla los necesita                                                                                                       |
| `expiresAt`                                | Fecha límite del envío (ver «Caducidad»)                                                                                                                                      |
| `requestId`, `tenantId`                    | Los añade `JobProducer` en el sobre                                                                                                                                           |

El asunto y el cuerpo no viajan: se rechaza cualquier otro campo. También se rechazan en `variables` un nombre propio de un secreto (`otp`, `token`, `code`…), una URL con credenciales y los nombres que alguna plantilla declara como secretos (`invitationUrl`, `resetUrl`). Además, `enqueue` valida los valores contra la plantilla: uno que no declara, o un `loginUrl` con parámetros, no llega a Redis ni a la DLQ.

### Caducidad

Todo job lleva `expiresAt`. Si ya pasó cuando toca enviarlo, en el primer intento o en un reintento, el job falla sin enviar y sin más reintentos, con el código `expired`.

- **OTP y tokens:** con `secrets`, `expiresAt` es obligatorio: el momento en que vence el código. Sin él, `enqueue` rechaza con `invalid_job`. Su duración aún no está definida en las specs.
- **Sin `expiresAt`:** se usa `EMAIL_QUEUE_TTL_MS`, 15 min por defecto (de 1 min a 24 h).
- **Máximo:** 24 h desde que se encola. Es lo que Resend recuerda la clave, así que un reintento no puede duplicar el correo por llegar tarde. `enqueue` rechaza una fecha posterior o ya pasada.

Un `replay` conserva la fecha original: pasado el plazo falla con `expired` y hay que encolar otro correo con una clave nueva.

### Cuánto tiempo están los secretos en Redis

De un job enviado solo queda su clave, para deduplicar durante 24 h: la dirección, las variables y los secretos se borran a la vez, con los mismos plazos de esta sección.

Los secretos nunca se copian a la DLQ. Del job se borran al completarse o fallar definitivamente, con tres intentos (esperas de 250 ms y 1 s). Lo que quede lo borra `EmailSecretsSweeper`, que repasa la cola al arrancar el Worker y cada minuto; la conciliación de la DLQ limpia además los jobs fallidos.

| Situación                                                        | Plazo máximo                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Job terminado, sin incidencias                                   | Inmediato                                                                                           |
| Job terminado; el Worker cayó antes de borrar o falló el borrado | 1 min si queda otro Worker en marcha; si no, al arrancar el siguiente                               |
| Job pendiente o en espera de un reintento                        | `expiresAt` + 1 min                                                                                 |
| El Worker cae durante el envío                                   | Unos 90 s tras la caída: otro Worker recupera el job y lo envía o, si ya venció, lo da por caducado |

Con un Worker en marcha y Redis disponible, el máximo es **`expiresAt` + 2 min**: 17 min con el plazo por defecto y 24 h 2 min con el mayor posible. A eso se suma lo que tarde el repaso en recorrer la cola.

**Límite:** el borrado lo hace el Worker. Si no hay ninguno en marcha, los secretos siguen en Redis, aunque hayan caducado, hasta que arranque uno.

Un `replay` de un correo que tenía secretos falla con `not_replayable`, o con `expired` si ya venció: hay que pedir otro.

### Retención de la DLQ

Una entrada de `email.dlq` lleva la dirección completa y las variables (nombres), sin secretos. Se conserva `EMAIL_DLQ_RETENTION_DAYS`: 14 días por defecto, de 1 a 30, contados desde el fallo.

- **Quién la borra:** la conciliación de la DLQ, que se ejecuta cada 5 min. Al arrancar un Worker puede no ejecutarse: si su planificación ya estaba en Redis, espera al siguiente turno, como mucho 5 min. No es un TTL de Redis: dejaría el id en la lista de la cola.
- **El job fallido original** se quita también al vencer ese plazo; si no, la conciliación volvería a copiarlo a la DLQ. Con más de 100 vencidos hacen falta varios barridos: al quitarlos, las páginas siguientes se desplazan y se saltan jobs (con 600 vencidos, el primero quita unos 300). Las entradas de la DLQ sí se borran todas en el primero.
- **Un `replay` que vuelve a fallar** es un fallo nuevo y empieza otro plazo.
- **Límite:** sin ningún Worker en marcha no se borra nada hasta que arranque uno.

Las demás DLQ no caducan: la retención es la opción `retentionMs` de `DeadLetterQueue`.

### Deduplicación

`idempotencyKey` debe ser un UUID v4 o v7; si no, `enqueue` rechaza con `invalid_job`. El `jobId` es `<tenantId>/<uuid>` (BullMQ no admite `:`), o solo el UUID si el contexto no tiene tenant, y es también la clave que recibe Resend. El tenant sale del contexto del servidor, no de la petición: el mismo UUID en dos tenants son dos correos.

Una clave que ya tiene job en su tenant no crea otro: ni pendiente, ni completado (24 h), ni fallido (mientras se conserve). Para reintentar un fallido se usa `replay` desde la DLQ antes de que caduque, o una clave nueva.

### Reintentos

Solo se reintentan los errores `retryable`, con `EMAIL_QUEUE_ATTEMPTS` intentos y una espera inicial de `EMAIL_QUEUE_BACKOFF_MS` que se duplica cada vez:

| Configuración         | Esperas          | Total     |
| --------------------- | ---------------- | --------- |
| Por defecto (5 y 5 s) | 5, 10, 20 y 40 s | 75 s      |
| Máxima (8 y 60 s)     | de 60 s a 64 min | 2 h 7 min |

A eso se suman hasta 5 s por intento y el tiempo en cola. Si el correo caduca antes, no se agotan los intentos: con la configuración máxima hay que subir también `EMAIL_QUEUE_TTL_MS`. Los errores `permanent` fallan al primer intento. Todo fallo definitivo pasa a `email.dlq`, y su motivo empieza por el `code` de la tabla de errores.

Con el adaptador nulo (`simulated: true`) el job falla sin reintentos con `provider_unavailable`: un correo no enviado nunca cuenta como enviado.

## Plantillas

`CodeTemplateRenderer` (`email-templates.ts`) genera el asunto, el HTML y el texto. `template` y `templateVersion` del job son `templateCode` y `templateVersion` de API.md §12.1; `EMAIL_TEMPLATE_VERSIONS` da la versión con la que encolar.

| Plantilla           | Versión | `variables`                            | `secrets`       |
| ------------------- | ------- | -------------------------------------- | --------------- |
| `otp`               | 1       | `firstName`                            | `otp`           |
| `invitation`        | 1       | `firstName`, `companyName`             | `invitationUrl` |
| `welcome`           | 1       | `firstName`, `companyName`, `loginUrl` | —               |
| `password-recovery` | 1       | `firstName`                            | `resetUrl`      |

- **Valores:** todos son obligatorios y no se admite ninguno más. Si falta, sobra o no es válido, el job falla sin reintentos con `invalid_job`; el error nombra el campo declarado, nunca un valor.
- **Nombres:** de 1 a 120 caracteres, con alguna letra o número visible, sin caracteres de control, saltos de línea ni cambios de dirección (tampoco U+061C). Por eso el asunto siempre es una sola línea. Tampoco admiten una URL, un dominio (también con emoji) ni una IPv4, que el cliente de correo podría convertir en enlace. Por eso se rechazan también una empresa llamada «Tienda.com» y una abreviatura sin espacio («Ma.Fernanda»; «Ma. Fernanda» sí vale).
- **`otp`:** de 4 a 16 letras o dígitos ASCII. Su formato aún no está definido en las specs.
- **Enlaces:** `https`, hasta 1000 caracteres ASCII, sin credenciales, comillas, ángulos, espacios ni barras invertidas. `loginUrl` no es secreto, así que tampoco admite `?`, `#`, `;` ni `=`, donde iría un token. Uno en la propia ruta no se detecta: `loginUrl` debe salir de la configuración del servidor, no de quien envía.
- **Escape:** todo valor se escapa en el HTML. En el texto va tal cual.
- **Sin recursos externos:** el único enlace es el que llega como valor.
- **No se guarda ni se registra** el correo generado: solo pasa a `EmailSender`.

Una versión publicada no cambia, tampoco en su maquetación: un reintento repite la clave, y Resend rechaza la misma clave con otro contenido. Para cambiarla se añade otra versión y se conserva la anterior mientras queden jobs suyos (en la DLQ, hasta `EMAIL_DLQ_RETENTION_DAYS`: 30 días como máximo). Los snapshots de `email-templates.spec.ts` fijan cada versión.

## Uso del puerto

`NotificationsModule` (`apps/worker/src/notifications`) provee `EmailSender`, que es a la vez el puerto y el token de Nest:

```ts
constructor(private readonly email: EmailSender) {}

const { providerMessageId, simulated } = await this.email.send({ to, subject, html, text, idempotencyKey });
```

`idempotencyKey` identifica el mensaje, no el intento: cada reintento repite la clave y el contenido. Resend la recuerda 24 h. Viaja al proveedor, así que no debe contener datos personales.

## Adaptador según la configuración

| `NODE_ENV`   | `RESEND_API_KEY` | `EMAIL_FROM` | Resultado                                                            |
| ------------ | ---------------- | ------------ | -------------------------------------------------------------------- |
| `production` | falta            | —            | El Worker no arranca                                                 |
| otro         | falta            | —            | `NullEmailSender`: no envía; registra el destino enmascarado (§12.1) |
| cualquiera   | válida           | falta        | El Worker no arranca                                                 |
| cualquiera   | válida           | válido       | `ResendEmailSender`                                                  |

Un valor con formato inválido impide arrancar en cualquier ambiente. `staging` sin clave usa el adaptador nulo: no envía nada.

## Errores

Todo fallo es un `EmailSendError` con `kind`, `code` y, si hubo respuesta, `status`.

| `kind`      | `code`                 | Cuándo                                                                   |
| ----------- | ---------------------- | ------------------------------------------------------------------------ |
| `retryable` | `network`              | `fetch` falla                                                            |
| `retryable` | `timeout`              | Pasan 5 s sin la respuesta completa, o `408`                             |
| `retryable` | `rate_limited`         | `429`, salvo las cuotas                                                  |
| `retryable` | `provider_unavailable` | `5xx`                                                                    |
| `retryable` | `in_progress`          | `409 concurrent_idempotent_requests`: el intento anterior sigue en curso |
| `retryable` | `invalid_response`     | `2xx` sin JSON o sin `id`                                                |
| `permanent` | `quota_exceeded`       | `429` por cuota diaria o mensual (`quota`: `daily` o `monthly`)          |
| `permanent` | `configuration`        | `3xx`, `401`, `403`, `404`, `405`                                        |
| `permanent` | `rejected`             | Cualquier otro `4xx`                                                     |
| `permanent` | `invalid_recipient`    | `to` no es una única dirección; no se llama al proveedor                 |
| `permanent` | `invalid_message`      | Asunto o clave idempotente no válidos; no se llama al proveedor          |
| `permanent` | `invalid_job`          | Datos del job o valores de la plantilla no válidos                       |
| `permanent` | `expired`              | Pasó `expiresAt`: al encolar o al procesar                               |
| `permanent` | `not_replayable`       | `replay` de un correo cuyos secretos ya se borraron                      |
| `permanent` | `template_unavailable` | La plantilla o su versión no existe                                      |
| `permanent` | `render_failed`        | La plantilla falló por otra causa                                        |
| `retryable` | `unexpected`           | El adaptador lanzó algo que no es un `EmailSendError`                    |

El mensaje del error es `code: texto fijo`, más el estado HTTP, la cuota, el campo no válido, el tipo de error o el código del sistema (`ECONNRESET`), pasado por `sanitizeError`. Nunca incluye el texto del proveedor ni el error original: pueden citar al destinatario o la clave.

## Preferencias por tipo de evento (BE-07-006)

`NOTIFICATION_EVENTS` es el catálogo de tipos de evento y la única fuente de cuáles son críticos (`otp` y `password-recovery`). Las rutas están en `apps/api/src/modules/notifications`.

`NotificationSender` lo consulta antes de encolar y antes de reintentar:

```ts
const policy = new NotificationDeliveryPolicy(preferences); // NotificationPreferenceRepository
if (await policy.isDeliveryAllowed(tenantId, userId, 'welcome', 'email')) {
  // encolar
}
```

- Un tipo crítico se permite siempre y sin leer las preferencias: un OTP sale aunque no estén disponibles.
- En los demás, sin registro se permite. Si la lectura falla, el error se propaga: quien encola no debe enviar.
- `tenantId` y `userId` salen del contexto del servidor, nunca de la petición.

El adaptador de `NotificationPreferenceRepository` debe filtrar por tenant y usuario, y `save` debe guardar todas las combinaciones indicadas o ninguna. Devuelve lo guardado antes y después (`SavedPreferences`), leído en la misma transacción: con eso se audita solo lo que cambió, también con dos escrituras simultáneas.

## Mutaciones

Cada cambio hace fallar al menos un test:

| Grupo                  | Mutaciones comprobadas                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clasificación          | Quitar el caso `429`, `5xx`, `408` o `401`/`403`; `409` concurrente permanente; todo `409` reintentable; `rejected` reintentable; `timeout` o `network` permanentes; respuesta no JSON sin capturar; `200` sin `id` aceptado                                                                                                                                                        |
| Timeout                | Sin `controller.abort()`; sin pasar `signal`; sin límite de plazo; sin `clearTimeout`                                                                                                                                                                                                                                                                                               |
| Petición               | Sin `Idempotency-Key`; clave distinta en cada intento; seguir redirecciones                                                                                                                                                                                                                                                                                                         |
| PII y clave            | Mensaje original del error de red; código del sistema sin filtrar; nombre del error del proveedor en el mensaje; sin `sanitizeError`; clave en una propiedad normal                                                                                                                                                                                                                 |
| Validación previa      | Sin validar el destinatario, la clave idempotente o los caracteres de control del asunto                                                                                                                                                                                                                                                                                            |
| Adaptador nulo         | Registrar el destino completo o el asunto; no validar; enmascarado con el dominio entero o con punycode                                                                                                                                                                                                                                                                             |
| Configuración          | `production` sin clave con el adaptador nulo; clave sin remitente; exigir clave fuera de `production`; clave o remitente sin validar; valor de la clave en el error; módulo siempre nulo; `WorkerModule` sin `NotificationsModule`                                                                                                                                                  |
| Reintentos             | Permanente reintentable y al revés; `unexpected` permanente; `render_failed` reintentable; backoff fijo; intentos o espera de la configuración ignorados; límites de las variables ampliados; política de la cola sin combinar o sin registrar; módulo sin processor                                                                                                                |
| Deduplicación          | `jobId` aleatorio; clave del proveedor distinta en cada intento; completados limitados a 1000; clave que no es un UUID aceptada, o su valor en el error; UUID sin normalizar; `jobId` o clave del proveedor sin el tenant                                                                                                                                                           |
| Cuota                  | Sin la cuota diaria o la mensual; todo `429` como cuota; `quota_exceeded` reintentable; `quota` sin exponer                                                                                                                                                                                                                                                                         |
| Nulo no enviado        | `simulated` ignorado, reintentable, `false` en el nulo o `true` en Resend                                                                                                                                                                                                                                                                                                           |
| Secretos del job       | Error ajeno sin sustituir o con su mensaje; DLQ sin `sanitizeData` (en el processor o en `libs/queue`); no borrar al completar o al fallar; borrar con un reintento pendiente; borrado que deja los secretos; datos no válidos intactos; `replay` sin `not_replayable`; errores de Redis sin sanear                                                                                 |
| Datos del job          | Encolar sin validar; campos de más; nombre de secreto o URL con credenciales en `variables`; nombre repetido                                                                                                                                                                                                                                                                        |
| LOW de BE-07-001       | Asunto en `invalid_message` (L-1); `secret: false` en `RESEND_API_KEY` (L-2); sin `\p{C}` en el nombre del remitente (L-3); coma en el destinatario (L-4)                                                                                                                                                                                                                           |
| Borrado de secretos    | Sin reintentos, o recalculando los datos en cada uno; no borrar si la DLQ da `error` o `duplicate`; conciliación que no limpia el original, o solo si lo mueve; módulo sin el repaso; repaso sin arranque, sin intervalo, sin completados, sin fallidos, sin alguno de los estados pendientes o de una sola página; repaso que avanza tras un error; limpiar pendientes sin caducar |
| Caducidad              | No comprobarla al procesar; comprobarla después de `secretsRemoved`; `expired` reintentable; `expiresAt` opcional; aceptar una fecha pasada o a más de 24 h; plazo por defecto ignorado; límites de `EMAIL_QUEUE_TTL_MS` ampliados                                                                                                                                                  |
| Colas de `libs/queue`  | Cola registrada por nombre con una política propia; sin listener `error`, sin él en las DLQ o sin sanear                                                                                                                                                                                                                                                                            |
| Nombres y formato      | Sin `password`, `credential` o `api_key` como nombres secretos; valores en el error de `variables` o `secrets`                                                                                                                                                                                                                                                                      |
| Render                 | Contenido o versión cambiados; OTP en el asunto; texto sin el enlace; recurso remoto en el HTML; registro sin plantillas en el módulo                                                                                                                                                                                                                                               |
| Escape                 | Sin escapar el texto, el enlace, `&`, `<`, `>`, `"` o `'`; escapar también el texto plano                                                                                                                                                                                                                                                                                           |
| Enlaces                | Admitir `http` o cualquier esquema; sin comprobar comillas y ángulos, no ASCII, credenciales, formato o longitud; `loginUrl` con query o fragmento                                                                                                                                                                                                                                  |
| Valores de plantilla   | Sin comprobar los que sobran, los que faltan o el tipo; nombre ajeno o valor en el error; nombre sin límite, vacío, con saltos de línea, separadores Unicode o cambios de dirección; OTP sin formato; nombres heredados                                                                                                                                                             |
| Secreto en `variables` | Processor que junta `secrets` con `variables`; `parseEmailJob` sin los nombres de las plantillas; `resetUrl` declarado como variable                                                                                                                                                                                                                                                |
| Correo no guardado     | Registrar el correo o las variables en el render o en el processor; devolver el correo como resultado del job                                                                                                                                                                                                                                                                       |
| LOW de BE-07-002-FIX   | Total del repaso leído una sola vez (L-1); `{ invalid: true }` siempre nuevo, o aceptado con otros campos (L-2); `MAX_EMAIL_TTL_MS` de 48 h y margen de reloj a 0 o a 10 min (L-3)                                                                                                                                                                                                  |

### BE-07-011

Ver «Mutaciones comprobadas (BE-07-011)» en `apps/api/src/modules/notifications/README.md`.

### BE-07-005

Son 78 con las de la API, en `apps/api/src/modules/notifications/README.md`.

### BE-07-004

Son 63 con las de la API (`apps/api/src/modules/notifications/README.md`):

| Grupo                  | Mutaciones comprobadas                                                                                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Envío                  | Tomar la clave de quien llama; no consultar las preferencias; validar después de registrar; encolar antes de registrar; guardar el destino completo o las variables; usar el tenant del contexto; no comprobar el del sobre; fallo de cola reintentable, sin marcar o con el error original |
| Validación al encolar  | `expiresAt` opcional con secretos; sin validar contra la plantilla; `find` sin el tenant; `loginUrl` con `;t=`                                                                                                                                                                              |
| Nombres                | Sin rechazar direcciones; rechazar solo `://`; sin NFKC; sin quitar los caracteres invisibles; rechazar cualquier punto entre letras                                                                                                                                                        |
| Estado desde el Worker | No guardar `sent`; no contar los intentos; `failed` siempre o nunca reintentable, o también con secretos; el adaptador nulo como enviado; sin reintentar la escritura; no guardar `failed` si falla el borrado de secretos                                                                  |
| Transiciones           | `sent` desde cualquier estado o solo desde `queued`; `failed` desde `sent`; `delivered` desde `queued`                                                                                                                                                                                      |
| Reintento              | Conservar la clave en el registro o en el job; no exigir `failed` o `retryable`; aceptar un job sin sus secretos; ignorar que otro se adelantó; no consultar las preferencias                                                                                                               |
| Señal de vida          | Módulo sin ella; clave sin caducidad; latir sin consumir la cola; latir solo al arrancar; acumular escrituras                                                                                                                                                                               |

### BE-07-004-FIX

Son 33:

| Grupo                     | Mutaciones comprobadas                                                                                                                                                                                                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retención de la DLQ (M-1) | Purga que no quita nada; barrido sin purga; contar el plazo desde la copia y no desde el fallo; volver a copiar a la DLQ un fallo vencido; dejar su job original, o quitar uno que ya no está fallido; caducar sin la opción; `retentionMs` sin validar; máximo de 31 días; 30 días por defecto; processor sin la retención; días tratados como horas |
| Respuesta perdida (L-2)   | Volver a la clave anterior; no comprobar si el job llegó; darlo por encolado si no se puede saber; otra clave en vez de repetirla; reintentar un job que no falló; no recurrir a `retryOf`, o hacerlo con cualquier fallo; no guardarlo; `find` que da todo por fallido                                                                               |
| Descarte en la DLQ (L-3)  | No descartar al reintentar; descartar antes de encolar; que un descarte fallido rechace; no descartar el envío sustituido si el reintento sí llegó; dejar el job si aún no tiene entrada; descartar un job que no falló; Worker que no descarta al enviar                                                                                             |
| Causas de `409` (API)     | No consultar las preferencias; ignorar que otro reintento se adelantó; no exigir `failed`; no exigir `retryable`; aceptar un job sin sus secretos                                                                                                                                                                                                     |
