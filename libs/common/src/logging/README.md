# Logs sin secretos (BE-12-008, BE-12-008-FIX)

`JsonLogger` escribe una línea JSON por evento y redacta antes de escribir. Es una red de seguridad (12-audit, regla 10): los módulos siguen sin registrar secretos, contraseñas, tokens ni biometría.

## Qué se redacta

- **Por clave** (`redact.ts`): el valor completo pasa a `[REDACTED]`.
  - Por fragmento, sin distinguir mayúsculas ni tildes: contraseñas (`password`, `pwd`, `contraseña`), secretos, tokens, `authorization`, cookies, `apiKey`, `privateKey`, `accessKey`, `signingKey`, `encryptionKey`, credenciales, sesión, URL de base de datos y Redis, `biometr*`, `huella`, `fingerprint`, `signature`, `svix*`. Los compuestos admiten `-`, `_`, `.` o un espacio (`api.key`).
  - Siglas `otp`, `dsn`, `curp`, `rfc`, `nss`, `clabe`: solo al principio o al final de una palabra de la clave. Así `footprint` o `rootPath` (contienen `otp`) se registran. Una sigla pegada a otra palabra también cuenta (`SMSOTPCode`), y en minúsculas si la sigue un sufijo conocido (`smsotpcode`, `employeecurphash`).
  - `pin`: solo como palabra completa (`userPin`, `pin_code`; no `spinner` ni `pinned`). `clave`: en cualquier palabra salvo `enclave`, `conclave` y `autoclave`; también redacta claves de catálogo como `claveProdServ`.
  - `code`: solo directamente dentro de un objeto de autenticación (`auth`, `oauth`, `login`, `mfa`...). Fuera es un código de error. **Decisión del Spec Owner (L-3):** `auth.data.code` y `auth.codes` se registran; heredar la regla a más niveles ocultaría `auth.error.code`, que hace falta para diagnosticar. Quien guarde ahí un código de un solo uso debe usar una clave sensible (`otp`).
- **Por valor** (`redact-text.ts`), en cualquier texto, también en `message`, `stack`, contexto y nombres de clave: solo se sustituye el fragmento.
  - `Bearer <token>` y `Basic <base64>`, también codificados (`%20Bearer%20x`), escapados (`Bearer \"x\"`) o con `:`, `=` o `+`. `basic auth` y otras palabras corrientes se conservan.
  - JWT/JWE, firmas `v1,<base64>` (también con `%2B`, `%2F`) y cabeceras `svix-*` o `svix_*`.
  - `password=x`, `pwd=x`, `secret=x`, `token=x` y similares, con `=` o `:`, con prefijo o sufijo (`REDIS_PASSWORD`) y dentro de JSON.
  - `scheme://usuario:clave@host` → `scheme://[REDACTED]@host`. Se respeta el `***` que ya dejó `sanitizeError`.
- **Errores**: `name`, `message`, `stack`, `cause` (recursivo) y `AggregateError.errors`.
- **Binarios** (`Buffer`, `Uint8Array`... y `{type:'Buffer',data:[…]}`): solo su tamaño.
- **Arreglos y envoltorios**: un arreglo se copia a un `Array` simple, sin subclase ni `toJSON`; `new String(x)` y similares se registran como el valor que envuelven.

## Campos propios de la línea

`time`, `level`, `service`, `context`, `requestId`, `tenantId`, `stack` y `extra` no los sustituye un objeto registrado. Si el objeto trae un campo con el nombre de uno presente en la línea, sale con `_` delante (`_level`).

## Límites

| Límite | Valor | Marca |
|---|---|---|
| Profundidad | 6 | `[MaxDepth]` |
| Objeto ya visitado | — | `[Circular]` |
| Caracteres por texto | 8192 | `…[truncado: N caracteres]` |
| Caracteres examinados por texto | 1 MiB | la anterior, o `[truncado: N caracteres]` sola si lo redactado podría acabar en un token partido |
| Elementos por arreglo | 100 | `[truncado: N elementos]` |
| Claves por objeto | 100 | `"[truncado]": "N claves"` |
| Bytes por línea (UTF-8, ya en JSON) | 256 KiB | las dos anteriores, `[truncado: N caracteres]` o `[truncado]` |

El texto se recorta después de redactar: al revés, un token partido dejaría de reconocerse. El contexto, el `requestId` y el stack se reservan antes que el objeto: uno enorme no los deja fuera.

## Qué no cubre

- Datos sensibles sin forma reconocible bajo una clave neutra o en un texto libre: una CURP suelta, `clave: x` o `pin: x` en un mensaje (`clave` también nombra permisos y catálogos), `Cookie: x`.
- Valores sin comillas en un texto: llegan hasta el primer espacio, comilla, `&`, `,` o `;`. En `password=a,b` queda `b`.
- URL HTTP cuya clave parece un puerto y sigue con `/`, `?` o `#` (`http://u:1234/x@h`): es indistinguible de `host:puerto/ruta`. Tampoco una URL entera codificada (`redis%3A%2F%2F…`).
- `@app/queue` conserva su propio redactor (`sanitizeError`), que examina 4096 caracteres; este recorre el texto completo, por lo que no comparten expresiones.
- Ante la duda se redacta de más: en `bearer ausente` se pierde la segunda palabra, en `invalid token: expired` el motivo, y en una URL con credenciales y otra `@` más adelante, todo hasta la última.

## Mutaciones

Cada cambio se aplicó a una copia y se ejecutaron los tests de esta carpeta. Las 36 murieron con el código de BE-12-008.

| Archivo | Mutaciones |
|---|---|
| `redact.ts`, claves | `otp` por fragmento; `rfc`/`curp`/`nss` por fragmento; quitar `biometr`, `signature`, `svix`, `curp` o `clabe`; siglas solo al principio; quitar `code` en auth; no propagar auth a los arreglos |
| `redact.ts`, recorrido | no redactar textos; no redactar nombres de clave; quitar `cause`; quitar `errors`; sin profundidad; sin ciclos; arreglos sin límite; objetos sin límite; `toJSON` sin redactar; conservar funciones; binarios visibles |
| `redact-text.ts` | quitar `Bearer`, la firma `v1`, la cabecera `svix` o los JWT; `Bearer` con mayúsculas exactas; `eyJ` sin límite de palabra; regex de JWT cuadrática (no termina en 90 s); sin recorte; recortar antes de redactar |
| `json-logger.ts` | no redactar el mensaje de texto, el `msg` de un `Error`, el stack, el contexto, el `requestId` o `extra` |

BE-12-008-FIX añade 92, que también mueren:

| Grupo | Mutaciones |
|---|---|
| Claves | cada corte de siglas, sufijo y separador; quitar cada clave nueva; `pin` por fragmento o prefijo; `enclave` sin excluir; sin quitar tildes |
| Auth | quitar cada palabra (`oauth2`, `authentication`, `login`, `signin`, `mfa`, `2fa`); `toJSON` que pierde el contexto de auth o no suma profundidad |
| Texto | quitar cada forma de `Bearer`, `Basic`, firma, clave/valor y URL; URL antes que las claves; expresiones cuadráticas |
| Línea | sin presupuesto; contar caracteres en vez de bytes o sin escapes; presupuesto por campo; stack al final; sin marca; el objeto sustituye los campos propios |
