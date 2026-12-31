# `@app/notifications`

Envío de correo por un puerto desacoplado del proveedor (BE-07-001) y cola `email` con reintentos (BE-07-002). Aún no hay plantillas (BE-07-003): hasta entonces todo job falla con `template_unavailable`.

## Encolar un correo

Los correos salen siempre por la cola, nunca dentro de una petición HTTP:

```ts
await new EmailQueueProducer(queue, {
  ttlMs: config.EMAIL_QUEUE_TTL_MS,
}).enqueue({
  idempotencyKey: messageId, // UUID v4 o v7
  to,
  template: 'otp',
  templateVersion: 1,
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
| `to`                                       | Aún no hay tabla de mensajes de la que leerlo (BE-07-004). No aparece en logs ni errores; sí se conserva en la DLQ, para el `replay`                                          |
| `template`, `templateVersion`, `variables` | Referencia y datos mínimos para generar el correo. La versión fija el contenido entre reintentos                                                                              |
| `secrets`                                  | OTP, tokens y enlaces que los lleven. Solo si la plantilla los necesita                                                                                                       |
| `expiresAt`                                | Fecha límite del envío (ver «Caducidad»)                                                                                                                                      |
| `requestId`, `tenantId`                    | Los añade `JobProducer` en el sobre                                                                                                                                           |

El asunto y el cuerpo no viajan: se rechaza cualquier otro campo. También se rechaza en `variables` un nombre propio de un secreto (`otp`, `token`, `code`…) o una URL con credenciales; un secreto con otro nombre no se detecta (p. ej. un token en la ruta de una URL) y debe ir en `secrets`.

### Caducidad

Todo job lleva `expiresAt`. Si ya pasó cuando toca enviarlo, en el primer intento o en un reintento, el job falla sin enviar y sin más reintentos, con el código `expired`.

- **OTP y tokens:** quien encola debe indicar en `expiresAt` el momento en que vence el código. Su duración aún no está definida en las specs.
- **Sin `expiresAt`:** se usa `EMAIL_QUEUE_TTL_MS`, 15 min por defecto (de 1 min a 24 h). También se aplica a un OTP encolado sin fecha.
- **Máximo:** 24 h desde que se encola. Es lo que Resend recuerda la clave, así que un reintento no puede duplicar el correo por llegar tarde. `enqueue` rechaza una fecha posterior o ya pasada.

Un `replay` conserva la fecha original: pasado el plazo falla con `expired` y hay que encolar otro correo con una clave nueva.

### Cuánto tiempo están los secretos en Redis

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

### Deduplicación

`idempotencyKey` debe ser un UUID v4 o v7; si no, `enqueue` rechaza con `invalid_job`. El `jobId` es `<tenantId>/<uuid>` (BullMQ no admite `:`), o solo el UUID si el contexto no tiene tenant, y es también la clave que recibe Resend. El tenant sale del contexto del servidor, no de la petición: el mismo UUID en dos tenants son dos correos.

Una clave que ya tiene job en su tenant no crea otro: ni pendiente, ni completado (24 h), ni fallido (14 días). Para reintentar un fallido se usa `replay` desde la DLQ antes de que caduque, o una clave nueva.

### Reintentos

Solo se reintentan los errores `retryable`, con `EMAIL_QUEUE_ATTEMPTS` intentos y una espera inicial de `EMAIL_QUEUE_BACKOFF_MS` que se duplica cada vez:

| Configuración         | Esperas          | Total     |
| --------------------- | ---------------- | --------- |
| Por defecto (5 y 5 s) | 5, 10, 20 y 40 s | 75 s      |
| Máxima (8 y 60 s)     | de 60 s a 64 min | 2 h 7 min |

A eso se suman hasta 5 s por intento y el tiempo en cola. Si el correo caduca antes, no se agotan los intentos: con la configuración máxima hay que subir también `EMAIL_QUEUE_TTL_MS`. Los errores `permanent` fallan al primer intento. Todo fallo definitivo pasa a `email.dlq`, y su motivo empieza por el `code` de la tabla de errores.

Con el adaptador nulo (`simulated: true`) el job falla sin reintentos con `provider_unavailable`: un correo no enviado nunca cuenta como enviado.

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
| `permanent` | `invalid_job`          | Datos del job no válidos                                                 |
| `permanent` | `expired`              | Pasó `expiresAt`: al encolar o al procesar                               |
| `permanent` | `not_replayable`       | `replay` de un correo cuyos secretos ya se borraron                      |
| `permanent` | `template_unavailable` | La plantilla o su versión no existe                                      |
| `permanent` | `render_failed`        | La plantilla falló por otra causa                                        |
| `retryable` | `unexpected`           | El adaptador lanzó algo que no es un `EmailSendError`                    |

El mensaje del error es `code: texto fijo`, más el estado HTTP, la cuota, el campo no válido, el tipo de error o el código del sistema (`ECONNRESET`), pasado por `sanitizeError`. Nunca incluye el texto del proveedor ni el error original: pueden citar al destinatario o la clave.

## Mutaciones

Cada cambio hace fallar al menos un test:

| Grupo                 | Mutaciones comprobadas                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clasificación         | Quitar el caso `429`, `5xx`, `408` o `401`/`403`; `409` concurrente permanente; todo `409` reintentable; `rejected` reintentable; `timeout` o `network` permanentes; respuesta no JSON sin capturar; `200` sin `id` aceptado                                                                                                                                                        |
| Timeout               | Sin `controller.abort()`; sin pasar `signal`; sin límite de plazo; sin `clearTimeout`                                                                                                                                                                                                                                                                                               |
| Petición              | Sin `Idempotency-Key`; clave distinta en cada intento; seguir redirecciones                                                                                                                                                                                                                                                                                                         |
| PII y clave           | Mensaje original del error de red; código del sistema sin filtrar; nombre del error del proveedor en el mensaje; sin `sanitizeError`; clave en una propiedad normal                                                                                                                                                                                                                 |
| Validación previa     | Sin validar el destinatario, la clave idempotente o los caracteres de control del asunto                                                                                                                                                                                                                                                                                            |
| Adaptador nulo        | Registrar el destino completo o el asunto; no validar; enmascarado con el dominio entero o con punycode                                                                                                                                                                                                                                                                             |
| Configuración         | `production` sin clave con el adaptador nulo; clave sin remitente; exigir clave fuera de `production`; clave o remitente sin validar; valor de la clave en el error; módulo siempre nulo; `WorkerModule` sin `NotificationsModule`                                                                                                                                                  |
| Reintentos            | Permanente reintentable y al revés; `unexpected` permanente; `render_failed` reintentable; backoff fijo; intentos o espera de la configuración ignorados; límites de las variables ampliados; política de la cola sin combinar o sin registrar; módulo sin processor                                                                                                                |
| Deduplicación         | `jobId` aleatorio; clave del proveedor distinta en cada intento; completados limitados a 1000; clave que no es un UUID aceptada, o su valor en el error; UUID sin normalizar; `jobId` o clave del proveedor sin el tenant                                                                                                                                                           |
| Cuota                 | Sin la cuota diaria o la mensual; todo `429` como cuota; `quota_exceeded` reintentable; `quota` sin exponer                                                                                                                                                                                                                                                                         |
| Nulo no enviado       | `simulated` ignorado, reintentable, `false` en el nulo o `true` en Resend                                                                                                                                                                                                                                                                                                           |
| Secretos del job      | Error ajeno sin sustituir o con su mensaje; DLQ sin `sanitizeData` (en el processor o en `libs/queue`); no borrar al completar o al fallar; borrar con un reintento pendiente; borrado que deja los secretos; datos no válidos intactos; `replay` sin `not_replayable`; errores de Redis sin sanear                                                                                 |
| Datos del job         | Encolar sin validar; campos de más; nombre de secreto o URL con credenciales en `variables`; nombre repetido                                                                                                                                                                                                                                                                        |
| LOW de BE-07-001      | Asunto en `invalid_message` (L-1); `secret: false` en `RESEND_API_KEY` (L-2); sin `\p{C}` en el nombre del remitente (L-3); coma en el destinatario (L-4)                                                                                                                                                                                                                           |
| Borrado de secretos   | Sin reintentos, o recalculando los datos en cada uno; no borrar si la DLQ da `error` o `duplicate`; conciliación que no limpia el original, o solo si lo mueve; módulo sin el repaso; repaso sin arranque, sin intervalo, sin completados, sin fallidos, sin alguno de los estados pendientes o de una sola página; repaso que avanza tras un error; limpiar pendientes sin caducar |
| Caducidad             | No comprobarla al procesar; comprobarla después de `secretsRemoved`; `expired` reintentable; `expiresAt` opcional; aceptar una fecha pasada o a más de 24 h; plazo por defecto ignorado; límites de `EMAIL_QUEUE_TTL_MS` ampliados                                                                                                                                                  |
| Colas de `libs/queue` | Cola registrada por nombre con una política propia; sin listener `error`, sin él en las DLQ o sin sanear                                                                                                                                                                                                                                                                            |
| Nombres y formato     | Sin `password`, `credential` o `api_key` como nombres secretos; valores en el error de `variables` o `secrets`                                                                                                                                                                                                                                                                      |
