# Logs sin secretos (BE-12-008, BE-12-008-FIX, BE-12-008-FIX2, BE-12-008-FIX3)

`JsonLogger` escribe una línea JSON por evento y redacta antes de escribir. Es una red de seguridad (12-audit, regla 10): los módulos siguen sin registrar secretos, contraseñas, tokens ni biometría.

## Qué se redacta

- **Por clave** (`sensitive-key.ts`, `redact.ts`): el valor completo pasa a `[REDACTED]`.
  - Por fragmento, sin distinguir mayúsculas ni tildes: contraseñas (`password`, `pwd`, `contraseña`, `contrasenia`), secretos, tokens, `authorization`, cookies, `apiKey`, `privateKey`, `accessKey`, `signingKey`, `encryptionKey`, credenciales, sesión, URL de base de datos y Redis, `biometr*`, `huella`, `fingerprint`, `signature`, `svix*`. Los compuestos admiten `-`, `_`, `.` o un espacio (`api.key`).
  - Siglas `otp`, `dsn`, `curp`, `rfc`, `nss`, `clabe`: solo al principio o al final de una palabra de la clave. Así `footprint` o `rootPath` (contienen `otp`) se registran. Una sigla pegada a otra palabra también cuenta (`SMSOTPCode`), y en minúsculas si la sigue un sufijo conocido (`smsotpcode`, `employeecurphash`).
  - `pin` y `nip`: solo como palabra completa (`userPin`, `pin_code`), en plural, numerados (`pins`, `pin2`) o pegados a un prefijo o sufijo conocido (`userpin`, `pincode`); no `spinner`, `pinned` ni `snippet`. `clave`: en cualquier palabra salvo `enclave`, `conclave` y `autoclave`; también redacta claves de catálogo como `claveProdServ`.
  - `code`: solo directamente dentro de un objeto de autenticación (`auth`, `oauth`, `login`, `mfa`...). Fuera es un código de error. **Decisión del Spec Owner (L-3):** `auth.data.code` y `auth.codes` se registran; heredar la regla a más niveles ocultaría `auth.error.code`, que hace falta para diagnosticar. Quien guarde ahí un código de un solo uso debe usar una clave sensible (`otp`).
- **Por valor** (`redact-text.ts`), en cualquier texto, también en `message`, `stack`, contexto y nombres de clave: solo se sustituye el fragmento.
  - `Bearer <token>` y `Basic <base64>`, también codificados (`%20Bearer%20x`), escapados (`Bearer \"x\"`), entre corchetes (`Bearer [x]`, `Bearer%5Bx%5D`) o con `:`, `=` o `+`. `basic auth` y otras palabras corrientes se conservan.
  - JWT/JWE, firmas `v1,<base64>` (también con `%2B`, `%2F`) y cabeceras `svix-*` o `svix_*`.
  - `password=x`, `pwd=x`, `secret=x`, `token=x` y similares, con `=` o `:`, con prefijo o sufijo (`REDIS_PASSWORD`) y dentro de JSON. También claves compuestas con `=` o entre comillas (`password.value=x`, `password[a][b]=x`, `user[password]=x`, con cualquier número de tramos) y codificadas en URL (`contrase%C3%B1a=x`, `CONTRASE%C3%91A=x`, `password%5B%5D=x`). `authorization_code=x`, también.
  - Cualquier clave entre comillas que sea sensible como clave de objeto (la misma lista: `"pin"`, `"userPin"`, `"otp"`, `"curp"`, `"signature"`, `"clave"`...), con un valor JSON detrás (`"pin":"1234"`, `\"nip\":1234`). **Decisión del Spec Owner (L-5 de FIX2 y L-2 de FIX3):** entre comillas la clave es inequívoca; en una frase (`pin: x`), no.
  - `pin` y `nip` sin comillas solo en la forma de `util.inspect`: tras `{` o `,` y con un valor entre comillas o numérico (`{ pin: '1234' }`).
  - `Cookie: a=x; b=y` y `Set-Cookie` con todos sus pares y atributos, y `cookie=x`. El valor acaba antes de otra cabecera (`; host: h`) y de una clave sensible que siga a un `;` o una `,` (`cookie: a=1; authorization: ApiKey x`), que se redacta aparte.
  - Una clave dentro de otro valor no lo recorta: se redactan el valor entero y el de esa clave. `password=Secret1: no vale` sale como `password=[REDACTED] [REDACTED] vale`, porque `Secret1` puede ser parte de la contraseña. **Principio del Spec Owner:** ante la duda se redacta de más.
  - En un arreglo de cabeceras en texto, el valor entre comillas que sigue al nombre de una con credencial: `'authorization', 'x'`.
  - Un objeto o arreglo bajo una de esas claves se redacta hasta su cierre real, contando niveles y saltando los textos; si no se cierra, hasta el final. Cuenta lo que `util.inspect` antepone (`Foo {…}`, `Map(1) {…}`, `[Object: null prototype] {…}`, `<ref *1> {…}`, `<Buffer …>`) y los textos que parte en varias líneas con `+`.
  - `Authorization: x`, `Authorization: <esquema> x` y todos sus parámetros (`Digest`, `AWS4-HMAC-SHA256` con `SignedHeaders=a;b`), también codificados. Fuera de esa cabecera, `Signature=x`, `X-Amz-Signature=x` y `X-Amz-Signature: x`. De `Bearer` y `Basic` se conserva el nombre del esquema.
  - `scheme://usuario:clave@host` → `scheme://[REDACTED]@host`. Se respeta el `***` que ya dejó `sanitizeError`.
- **Arreglos de cabeceras** (`redact.ts`): en `rawHeaders`, `headers` y similares, con nombre y valor alternos o en parejas, el valor que sigue a un nombre sensible. En cualquier otro arreglo, solo tras una cabecera inequívoca (`authorization`, `cookie`, `set-cookie`, `svix-*`, `x-*token*`...) en posición par. También en una lista de nombres: de `{ allowedHeaders: ['authorization', 'x-request-id'] }` se pierde el segundo.
- **Errores**: `name`, `message`, `stack`, `cause` (recursivo) y `AggregateError.errors`.
- **Binarios** (`Buffer`, `Uint8Array`... y `{type:'Buffer',data:[…]}`): solo su tamaño.
- **Arreglos y envoltorios**: un arreglo se copia a un `Array` simple, sin subclase ni `toJSON`; `new String(x)` y similares se registran como el valor que envuelven.

## Campos propios de la línea

`time`, `level`, `service`, `context`, `requestId`, `tenantId`, `stack` y `extra` no los sustituye un objeto registrado. Si el objeto trae un campo con el nombre de uno presente en la línea, sale con `_` delante (`_level`), o con más si ese nombre también está ocupado. Lo mismo ocurre con dos claves que quedan iguales al redactarlas. Ningún valor se pierde.

## Límites

| Límite | Valor | Marca |
|---|---|---|
| Profundidad | 6 | `[MaxDepth]` |
| Objeto ya visitado | — | `[Circular]` |
| Caracteres por texto | 8192 | `…[truncado: N caracteres]` |
| Caracteres examinados por texto | 1 MiB | la anterior; no se registra el último tramo examinado (hasta un espacio, comilla, `<` o `>`), que podría ser un secreto partido |
| Elementos por arreglo | 100 | `[truncado: N elementos]` |
| Claves por objeto | 100 | `"[truncado]": "N claves"` |
| Bytes por línea (UTF-8, ya en JSON) | 256 KiB | las dos anteriores, `[truncado: N caracteres]` o `[truncado]` |

El texto se recorta después de redactar: al revés, un token partido dejaría de reconocerse. El contexto, el `requestId` y el stack se reservan antes que el objeto: uno enorme no los deja fuera.

## Qué no cubre

- Datos sensibles sin forma reconocible bajo una clave neutra o en un texto libre: una CURP suelta, `clave: x`, `pin: x` o `nip: x` en un mensaje (`clave` también nombra permisos y catálogos). Con la forma de `util.inspect` y sin comillas solo se cubren `pin` y `nip`: `{ otp: '1' }` o `{ curp: 'x' }` se registran. Esa forma también aparece en frases: de `datos, pin: 1234` se redacta el número.
- Un `Error` bajo una clave sensible en una salida de `util.inspect` (`secret: Error: x`): solo se redacta el nombre de la clase. Tampoco las propiedades añadidas a un `new String(x)` ni lo que escribe un `inspect.custom` con espacios.
- Un tramo de clave con espacios, puntos o letras acentuadas entre corchetes (`password[a b]=x`, `password[a.b]=x`, `password[ñ]=x`).
- Cookies mal formadas: con espacios junto al `=` (`Cookie: a = x`) o con JSON sin codificar (`Cookie: c={"k":"x"}`).
- Pares de una cookie detrás de otra cabecera: en `cookie: a=1; host: h; b=x` queda `x`.
- Cabeceras como objetos `{"name":"authorization","value":"x"}`: el nombre y el valor son campos distintos.
- Un valor en la línea siguiente a su clave, también entre comillas (`"otp":` y debajo `"1"`; `JSON.stringify` no lo escribe así), y claves compuestas sin comillas con `:` (`password.value: x`): se confunden con `token.service.js:12`.
- Valores sin comillas en un texto: llegan hasta el primer espacio, comilla, `&`, `,` o `;`. En `password=a,b` queda `b`.
- URL HTTP cuya clave parece un puerto y sigue con `/`, `?` o `#` (`http://u:1234/x@h`): es indistinguible de `host:puerto/ruta`. Tampoco una URL entera codificada (`redis%3A%2F%2F…`).
- `@app/queue` conserva su propio redactor (`sanitizeError`), que examina 4096 caracteres; este recorre el texto completo, por lo que no comparten expresiones.
- Ante la duda se redacta de más: en `bearer ausente` se pierde la segunda palabra, en `invalid token: expired` y en `password=x_secret: inválida` el motivo, en `Authorization: x rechazada` la palabra que sigue al valor, en `token: caducado { a: 1 }` el objeto (parece una clase de `util.inspect`), en `Cookie: x, status=401` el par, en `["cookie","accept"]` el segundo nombre, y en una URL con credenciales y otra `@` más adelante, todo hasta la última.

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

BE-12-008-FIX2 añade 59, que también mueren:

| Grupo | Mutaciones |
|---|---|
| Claves | quitar `nip`, `userpin`, `pincode`, `pins`, `pin2`, `contrasenia` o el sufijo `number`; `pin` por fragmento |
| Texto | cada forma de `Authorization`, clave compuesta, clave codificada y `Bearer [x]`; sufijo con guion; regla `4n+1` de `Basic` |
| Objetos en texto | sin contar niveles; sin saltar textos; cada clase de comilla; cierres escapados; sin cerrar |
| Corte | conservar el último tramo de un texto sin examinar del todo, o quitarlo siempre |
| Línea | un solo `_`; nombres libres sin mirar los del objeto; stack o contexto con presupuesto propio; `tenantId` sin redactar |
| Rendimiento | expresión cuadrática; ruta de clave sin acotar |

BE-12-008-FIX3 añade 73, que también mueren:

| Grupo | Mutaciones |
|---|---|
| `Authorization` | `;` fuera del valor o como separador; `;nombre=` dentro del valor; espacio y `=` codificados; base64 con `+`; comillas simples; `Signature=` suelta |
| `util.inspect` | quitar cada prefijo (`<ref>`, clase, tamaño, etiqueta, `<X prototype>`, `null prototype`, `Arguments`), `<Buffer>` o los textos unidos con `+`; clase sin tamaño ante `[` |
| Claves | `Ñ` en cada codificación; `authorization_code`; cuatro tramos como máximo; ruta de un solo tramo; `"nip"`/`"pin"` sin comillas o sin valor JSON; `Bearer%5B` y similares |
| `Cookie` | un solo par; `&` en cabecera y en query; fecha de `Expires`; coma como separador |
| Cabeceras en arreglo | quitar la regla en texto o en objetos; posición impar; listas de campos |
| Vivas en el QA de FIX2 | no cortar en `<` ni en `>`; un solo tramo; no redactar lo pegado tras el cierre |

La ronda 2 de BE-12-008-FIX3 añade 45, que también mueren, y repite 13 de las anteriores sobre el código nuevo:

| Grupo | Mutaciones |
|---|---|
| Corte de `Cookie` y `Authorization` | no cortar; cortar solo esos valores o no hacerlo tras un objeto; cortar siempre o ante una clave sin valor; mirar solo la primera clave; otra cabecera que no corta; dejar a la vista lo pegado a la clave; no reanudar la cookie tras una clave con `=`, o reanudarla tras `:` |
| `{ pin: '1' }` | quitar `pin` o `nip`; sin exigir `{` o `,`, o solo uno de ellos; cualquier valor; sin números, negativos, textos, acentos graves o comillas escapadas |
| Claves entre comillas | sin la regla; cualquier clave; solo `nip` y `pin`; sin exigir un valor JSON, o solo textos; `%22`; `X-Amz-Signature:`; quitar `signature`, `session` o `clave` de la lista |
| Vivas en el QA de la ronda 1 | `session` en las cabeceras `x-*`; `svix-*` en un arreglo; comilla en `signature="x"` |

La ronda 3 cambia el corte por la unión de los valores (`redactKeyValues`). Añade 29, que también mueren, y repite 11 de las anteriores. Las del corte de la ronda 2 ya no aplican.

| Grupo | Mutaciones |
|---|---|
| Unión de valores | cortar una cookie en cualquier clave, nunca o sobre lo ya cubierto; no crecer con una clave interior; no redactar el valor exterior; saltar siempre, dentro de otro valor o nunca lo que va entre comillas; marca repetida; presupuesto de solapes sin efecto o a cero |
| Formas sueltas | acentos graves; comilla sin cerrar; lista codificada de un parámetro; `Bearer%5B` y `Signature=` antes de lo que les toca; cada ajuste ante el `usuario:clave@` de una URL |
| Cookie | no reanudarla, o reanudarla tras `:`; otra cabecera que no corta |
| Listas y límites | claves entre comillas de 20 o 101 caracteres; sin `trailers`; sin lo pegado a un objeto |

El corpus «no muestra nada que ya se redactaba» fija las formas que encontró un fuzz contra la versión de BE-12-008-FIX2.
