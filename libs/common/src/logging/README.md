# Logs sin secretos (BE-12-008)

`JsonLogger` escribe una línea JSON por evento y redacta antes de escribir. Es una red de seguridad (12-audit, regla 10): los módulos siguen sin registrar secretos, contraseñas, tokens ni biometría.

## Qué se redacta

- **Por clave** (`redact.ts`): el valor completo pasa a `[REDACTED]`.
  - Por fragmento: contraseñas, secretos, tokens, `authorization`, cookies, claves de API y privadas, credenciales, sesión, URL de base de datos y Redis, `biometr*`, `signature`, `svix*`.
  - Siglas `otp`, `dsn`, `curp`, `rfc`, `nss`, `clabe`: solo al principio o al final de una palabra de la clave. Así `footprint` o `rootPath` (contienen `otp`) se registran.
  - `code`: solo directamente dentro de un objeto de autenticación (`auth`, `oauth`, `login`, `mfa`...). Fuera es un código de error.
- **Por valor** (`redact-text.ts`), en cualquier texto, también en `message`, `stack`, contexto y nombres de clave: `Bearer <token>`, JWT/JWE, firmas `v1,<base64>` y cabeceras `svix-*: valor`. Solo se sustituye el fragmento.
- **Errores**: `name`, `message`, `stack`, `cause` (recursivo) y `AggregateError.errors`.
- **Binarios** (`Buffer`, `Uint8Array`...): solo su tamaño.

## Límites

| Límite | Valor | Marca |
|---|---|---|
| Profundidad | 6 | `[MaxDepth]` |
| Objeto ya visitado | — | `[Circular]` |
| Caracteres por texto | 8192 | `…[truncado: N caracteres]` |
| Elementos por arreglo | 100 | `[truncado: N elementos]` |
| Claves por objeto | 100 | `"[truncado]": "N claves"` |

El texto se recorta después de redactar: al revés, un token partido dejaría de reconocerse. No hay límite para el tamaño total de la línea.

## Qué no cubre

- Datos sensibles sin forma reconocible bajo una clave neutra o en un texto libre: `password=x`, `Basic <base64>`, `redis://u:clave@h`, una CURP suelta. Para mensajes de error ajenos existe `sanitizeError` de `@app/queue`.
- Ante la duda se redacta de más: en `bearer ausente` se pierde la segunda palabra.

## Mutaciones

Cada cambio se aplicó a una copia y se ejecutaron los tests de esta carpeta. Las 36 mueren.

| Archivo | Mutaciones |
|---|---|
| `redact.ts`, claves | `otp` por fragmento; `rfc`/`curp`/`nss` por fragmento; quitar `biometr`, `signature`, `svix`, `curp` o `clabe`; siglas solo al principio; quitar `code` en auth; no propagar auth a los arreglos |
| `redact.ts`, recorrido | no redactar textos; no redactar nombres de clave; quitar `cause`; quitar `errors`; sin profundidad; sin ciclos; arreglos sin límite; objetos sin límite; `toJSON` sin redactar; conservar funciones; binarios visibles |
| `redact-text.ts` | quitar `Bearer`, la firma `v1`, la cabecera `svix` o los JWT; `Bearer` con mayúsculas exactas; `eyJ` sin límite de palabra; regex de JWT cuadrática (no termina en 90 s); sin recorte; recortar antes de redactar |
| `json-logger.ts` | no redactar el mensaje de texto, el `msg` de un `Error`, el stack, el contexto, el `requestId` o `extra` |
