# `@app/notifications`

Envío de correo por un puerto desacoplado del proveedor (07-notifications, BE-07-001). Hoy no hay cola (BE-07-002) ni plantillas (BE-07-003).

## Uso

`NotificationsModule` (`apps/worker/src/notifications`) provee `EmailSender`, que es a la vez el puerto y el token de Nest:

```ts
constructor(private readonly email: EmailSender) {}

const { providerMessageId } = await this.email.send({ to, subject, html, text, idempotencyKey });
```

`idempotencyKey` identifica el mensaje, no el intento: cada reintento repite la clave y el contenido. Resend la recuerda 24 h; pasado ese plazo, un reintento puede duplicar el correo. Viaja al proveedor, así que no debe contener datos personales.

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
| `retryable` | `rate_limited`         | `429`, incluidas las cuotas diaria y mensual                             |
| `retryable` | `provider_unavailable` | `5xx`                                                                    |
| `retryable` | `in_progress`          | `409 concurrent_idempotent_requests`: el intento anterior sigue en curso |
| `retryable` | `invalid_response`     | `2xx` sin JSON o sin `id`                                                |
| `permanent` | `configuration`        | `3xx`, `401`, `403`, `404`, `405`                                        |
| `permanent` | `rejected`             | Cualquier otro `4xx`                                                     |
| `permanent` | `invalid_recipient`    | `to` no es una única dirección; no se llama al proveedor                 |
| `permanent` | `invalid_message`      | Asunto o clave idempotente no válidos; no se llama al proveedor          |

El mensaje del error es un texto fijo más el estado HTTP o el código del sistema (`ECONNRESET`), pasado por `sanitizeError`. Nunca incluye el texto del proveedor ni el error original: pueden citar al destinatario o la clave.

## Pendiente para BE-07-002

Un `429` por cuota diaria o mensual es `retryable`, igual que uno por exceso de peticiones por segundo, pero la cuota tarda horas o días en renovarse: los reintentos se agotarían antes. BE-07-002 debe distinguirlo o limitar el backoff total. Resend lo indica en el campo `name` de la respuesta (`daily_quota_exceeded`, `monthly_quota_exceeded` o `rate_limit_exceeded`); hoy `EmailSendError` no lo expone y los tres casos llegan como `rate_limited`.

## Mutaciones

Cada cambio hace fallar al menos un test:

| Grupo             | Mutaciones comprobadas                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clasificación     | Quitar el caso `429`, `5xx`, `408` o `401`/`403`; `409` concurrente permanente; todo `409` reintentable; `rejected` reintentable; `timeout` o `network` permanentes; respuesta no JSON sin capturar; `200` sin `id` aceptado       |
| Timeout           | Sin `controller.abort()`; sin pasar `signal`; sin límite de plazo; sin `clearTimeout`                                                                                                                                              |
| Petición          | Sin `Idempotency-Key`; clave distinta en cada intento; seguir redirecciones                                                                                                                                                        |
| PII y clave       | Mensaje original del error de red; código del sistema sin filtrar; nombre del error del proveedor en el mensaje; sin `sanitizeError`; clave en una propiedad normal                                                                |
| Validación previa | Sin validar el destinatario, la clave idempotente o los caracteres de control del asunto                                                                                                                                           |
| Adaptador nulo    | Registrar el destino completo o el asunto; no validar; enmascarado con el dominio entero o con punycode                                                                                                                            |
| Configuración     | `production` sin clave con el adaptador nulo; clave sin remitente; exigir clave fuera de `production`; clave o remitente sin validar; valor de la clave en el error; módulo siempre nulo; `WorkerModule` sin `NotificationsModule` |
