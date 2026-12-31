# Cambios propuestos al DBML v3.5 (X-P0-02)

Propuesta del Database Owner a partir de la [auditoría](AUDITORIA_DBML_v3.5.md). **Nada está aprobado:** el DBML y ADR-005 siguen igual hasta que lo decida el humano.

- **ADR (técnico):** cambio conservador sin regla de negocio. Se pueden aprobar todos juntos en un solo ADR que cierre ADR-005.
- **ADR:** cambia tablas o columnas, o amplía otro ADR; conviene revisarlo aparte.
- **DECISIÓN ABIERTA:** regla de dominio, comercial, legal o de seguridad. Aquí solo hay una recomendación.

## 1. Decisiones abiertas para el humano

Las DA-1, DA-2, DA-3, DA-18 bloquean tablas; las demás tienen un comportamiento provisional seguro.

| Id | Pregunta | Tipo | Qué bloquea o condiciona | Recomendación provisional | Cambio |
|---|---|---|---|---|---|
| DA-1 | ¿La suscripción es del tenant, de cada empresa o admite ambas? | comercial | Migrar `comercial.suscripciones` y las tablas ligadas (P2) | Una suscripción por tenant. La cabecera del DBML (L4) la deja abierta y D-13 la recoge: conviene decidirla junto con DA-18. Coinciden con ello la nota del DBML («por defecto alcance tenant»), DB-09-002 y BE-10-001 (un Stripe Customer por tenant). `suscripcion_empresas` queda solo para repartir cupo. | C-9 |
| DA-2 | ADR-004: ¿qué mecanismo de sesión y de MFA se usa? (ya abierta como D-2) | técnica y de seguridad | Migrar `sesiones_auth` y `desafios_auth` (P1) | Sesión opaca con un único hash de token, y tablas de MFA definidas en ese mismo ADR. | C-14 |
| DA-3 | ¿`asistencias` guarda una fila por empleado y día, o una por turno? | dominio RH | Migrar `rh.asistencias` y lo que depende de ella (P5) | Ninguna segura: elegir mal obliga a recalcular históricos. Dato a favor de una fila por día: BE-18-008 habla de «asistencias diarias». En contra: `sesiones_jornada` admite varios turnos por día. Se puede esperar, porque es P5. | C-25 |
| DA-4 | ¿Los roles de plataforma serán siempre fijos y de solo lectura? (amplía D-9) | dominio y seguridad | Forma definitiva de `administradores_plataforma` | Roles y permisos de plataforma fijos en código; la tabla solo guarda quién tiene cada uno. | C-12 |
| DA-5 | ¿Los catálogos legales y de sistema son globales o una copia por tenant? | dominio | Seeds de nueve catálogos | Una copia por tenant con `tenant_id NOT NULL`. No abre excepciones en RLS. | C-17 |
| DA-6 | ¿Qué valores y transiciones admite cada estado o tipo sin documentar? | dominio, por módulo | Los `CHECK` o enums de esas columnas | `text NOT NULL` sin lista cerrada hasta que el `spec.md` del módulo la fije. | C-18 |
| DA-7 | ¿Qué alcances tiene una tolerancia y cuál gana si coinciden varios? | dominio RH | `rh.politicas_tolerancia` (P5) | Usar solo `politicas_tolerancia` y que gane la más específica; falta confirmar el orden. | C-26 |
| DA-8 | ¿Qué relación define al jefe con permisos sobre un empleado? | dominio RH | BE-05-009 y revisiones (P4/P5) | `relaciones_reporte` vigente, tipo `directa` y `principal`. | C-27 |
| DA-9 | ¿Corrección de marcaje y revisión de asistencia son un flujo o dos? | dominio RH | Módulos 18 y 19 (P5) | Dos flujos: corregir añade un marcaje; revisar solo cambia la clasificación. | C-28 |
| DA-10 | ¿Un registro patronal cubre varios centros, o un centro tiene varios registros? | dominio fiscal e IMSS | `rh.centros_trabajo` y `rh.registros_patronales` (P3) | Mantener el `Ref` existente (centro → registro) y no crear el inverso. | C-29 |
| DA-11 | ¿CURP, RFC y número de empleado son únicos por empresa o por tenant, y qué ocurre en un reingreso? ¿Dos tenants pueden registrar el mismo RFC de empresa? | dominio RH y comercial | Índices únicos de `rh.empleados` y `rh.empresas` (P3/P4) | Número de empleado único por empresa. RFC y CURP repetidos avisan, pero no bloquean. Sin unicidad entre tenants, porque revelaría que el RFC existe en otro. | C-35 |
| DA-12 | ¿CURP, RFC, NSS y CLABE se cifran por columna? ¿Quién custodia las claves? | seguridad y privacidad | `rh.empleados` con datos reales (P4) | Cifrar con versión de clave e índice ciego (HMAC) para buscar y comprobar duplicados. | C-33 |
| DA-13 | Si un empleado cambia de empresa, ¿conserva su expediente o se crea otro? ¿Puede tener contrato con una empresa distinta de la suya? | dominio RH | Restricciones entre `empresa_id` y `empleado_id` (P4) | No forzar la igualdad en BD, porque rompería históricos; validarla en el caso de uso. | C-36 |
| DA-14 | ¿Qué documento justifica una ausencia y cómo se vincula una incapacidad a un incidente? | dominio y privacidad médica | `solicitudes_tiempo` e `incidentes_laborales` (P6) | Enlazar un documento marcado como sensible, sin copiar diagnóstico. | C-37 |
| DA-15 | ¿Qué puede ver soporte, con qué aprobación y por cuánto tiempo? | dominio y seguridad | `plataforma.accesos_soporte` (P1) | Solo lectura, con aprobación del tenant y vencimiento. Nunca datos médicos, bancarios, biométricos ni documentos. | C-38 |
| DA-16 | ¿Un sueldo general puede coexistir con sueldos por puesto? | dominio RH | Regla de solape de `rh.salarios` (P4) | Impedir solapes dentro del mismo ámbito (general, o mismo puesto) y avisar si conviven ambos. | C-39 |
| DA-17 | ¿Quién valida los límites legales 2026–2030 y contra qué publicación? | legal | Seed de `rh.etapas_normativas_jornada` (P5) | Crear las tablas vacías y no sembrar hasta tener revisión jurídica. | C-41 |
| DA-18 | D-13: ¿qué se cobra en comunicaciones, a quién (tenant o empresa) y con qué cuota? | comercial | Migrar `tarifas_comunicacion`, `paquetes_comunicacion`, `consumos_comunicacion` y `compras_paquete_comunicacion`; BE-07-007, BE-07-008, BE-07-009, DB-07-003 y FE-07-006 | No crear las cuatro tablas en P1 y decidirlo en P2 junto con DA-1, opción que ya ofrece D-13. El correo transaccional no las necesita. | C-43 |

Los otros bloqueantes (H-11, H-12, H-15, H-50, H-55) no necesitan una regla nueva, sino aprobar C-10, C-11, C-13, C-44.

## 2. Resumen de cambios

| Id | Cambio | Resuelve | Compatible con el DBML | Requiere |
|---|---|---|---|---|
| C-1 | `Ref` de `tenant_id` a `plataforma.tenants` | H-01 | Sí: solo añade `Ref` | ADR (técnico) |
| C-2 | FK compuestas por tenant | H-02, H-03 | Sí: el propio DBML lo pide (L7) | ADR (técnico) |
| C-3 | `Ref` que faltan | H-04 | Sí: solo añade `Ref` | ADR (técnico) |
| C-4 | Regla de obligatoriedad | H-05 | Sí: concreta lo que el DBML no dice | ADR (técnico); cada módulo revisa su lista |
| C-5 | `unique` de identidad, dinero y secretos | H-06 | Sí: solo añade restricciones | ADR (técnico) |
| C-6 | `unique` de catálogos, versiones e hijas | H-07 | Sí: solo añade restricciones | ADR (técnico) |
| C-7 | Vigencias | H-08 | Sí; la exclusión va en SQL, fuera de `schema.prisma` | ADR (técnico) |
| C-8 | Romper el ciclo de tarifas | H-09 | Sí: conserva las columnas | ADR (técnico) |
| C-9 | Alcance de la suscripción | H-10 | Sí en ambos casos | **DECISIÓN ABIERTA** DA-1 + ADR |
| C-10 | Completar `roles` | H-11 | No: añade tres columnas | ADR (amplía ADR-008) |
| C-11 | Alcance de empresa en membresías e invitaciones | H-12, H-50 | No: añade columnas y dos tablas | ADR (amplía ADR-008). La regla de negocio sigue en D-11 |
| C-12 | Roles de plataforma | H-13 | Sí | **DECISIÓN ABIERTA** DA-4 + ADR |
| C-13 | Catálogo de permisos y autor de la asignación | H-14, H-15 | Parcial: añade una columna | ADR (amplía ADR-008) |
| C-14 | Sesiones, desafíos y MFA | H-16, H-17, H-18 | No: requiere columnas y tablas nuevas | **DECISIÓN ABIERTA** DA-2 = ADR-004 |
| C-15 | Clases de RLS y roles de BD | H-19, H-20 | Sí | ADR (X-P0-04) |
| C-16 | Filas sin tenant | H-21 | Parcial: añade dos columnas | ADR (junto con la spec de 12-audit) |
| C-17 | Catálogos por tenant | H-22 | Sí | **DECISIÓN ABIERTA** DA-5 |
| C-18 | Estados y tipos | H-23 | Sí para las documentadas | ADR (técnico) para las documentadas; **DECISIÓN ABIERTA** DA-6 para el resto |
| C-19 | Marcas de tiempo | H-24, H-47 | No: añade columnas y renombra una | ADR (técnico) |
| C-20 | Un solo registro de archivos | H-25 | No: cambia columnas | ADR |
| C-21 | Tablas de solo inserción | H-26 | Sí: permisos y triggers | ADR (técnico) |
| C-22 | Claves idempotentes | H-27 | No: añade una columna en tres tablas | ADR (técnico) |
| C-23 | Tabla outbox | H-43 | No: tabla nueva | ADR (desbloquea BE-01-011) |
| C-24 | Horarios solo versionados | H-28, H-35 | No: retira columnas | ADR con revisión de 17-schedules |
| C-25 | Granularidad de asistencias | H-29 | Por día, sí; por turno, añade una columna | **DECISIÓN ABIERTA** DA-3 |
| C-26 | Tolerancias | H-30 | No: mueve y añade columnas | **DECISIÓN ABIERTA** DA-7 + ADR |
| C-27 | Fuente de la jefatura | H-31 | Parcial: retira una columna | **DECISIÓN ABIERTA** DA-8 |
| C-28 | Corrección y revisión | H-32 | Sí | **DECISIÓN ABIERTA** DA-9 |
| C-29 | Registro patronal y centro | H-33 | Parcial: omite una columna | **DECISIÓN ABIERTA** DA-10 |
| C-30 | Columnas duplicadas | H-34 | No: retira tres columnas | ADR |
| C-31 | Moneda de los importes | H-36 | No: añade una columna | ADR (técnico) |
| C-32 | Tipos y nombres | H-46, H-37 | Parcial: renombra cuatro columnas | ADR (técnico) |
| C-33 | Cifrado e identificadores | H-38, H-39 | No: añade columnas | ADR; **DECISIÓN ABIERTA** DA-12 |
| C-34 | Referencia del marcaje | H-40 | Sí | ADR (técnico) |
| C-35 | Unicidad de personas y empresas | H-42 | Sí | **DECISIÓN ABIERTA** DA-11 |
| C-36 | Coherencia de empresa | H-41 | Sí | **DECISIÓN ABIERTA** DA-13 |
| C-37 | Evidencia de ausencias e incidentes | H-45 | No: añade columnas | **DECISIÓN ABIERTA** DA-14 + ADR |
| C-38 | Acceso de soporte | H-51 | No: añade una columna | **DECISIÓN ABIERTA** DA-15 + ADR |
| C-39 | Solape de salarios | H-52 | Sí | **DECISIÓN ABIERTA** DA-16 |
| C-40 | FK entre fases | H-48 | Sí | ADR (técnico, X-P0-03) |
| C-41 | Seed normativo | H-49 | Sí | **DECISIÓN ABIERTA** DA-17 |
| C-42 | Funciones sin tabla y retención | H-44, H-53 | No: tablas nuevas | ADR por módulo |
| C-43 | Modelo comercial de comunicaciones | H-54 | Por tenant, sí; por empresa, añade columnas. La cuota no está en el DBML | **DECISIÓN ABIERTA** DA-18 (= D-13) + ADR |
| C-44 | Completar `mensajes` | H-55 | No: añade tres columnas | ADR (técnico), con revisión de 07-notifications |

## 3. Detalle

### C-1. `Ref` de `tenant_id` a `plataforma.tenants`

- **Tablas:** Las 61 tablas de la auditoría §4.1.
- **Problema:** `tenant_id` sin `Ref` a `plataforma.tenants` (H-01, ALTA).
- **Compatible con el DBML:** Sí: solo añade `Ref`.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** FK `tenant_id → plataforma.tenants(id)`, `ON DELETE RESTRICT`, en todas.

### C-2. FK compuestas por tenant

- **Tablas:** 42 tablas padre y 78 hijas.
- **Problema:** FK simple entre tablas de tenant (H-02, ALTA); FK de tenant hacia `plataforma.usuarios` (H-03, MEDIA).
- **Compatible con el DBML:** Sí: el propio DBML lo pide (L7).
- **Requiere:** ADR (técnico).

**Cambio propuesto:**

1. `UNIQUE (tenant_id, id)` en cada padre.
2. Sustituir los 163 `Ref` simples por `(tenant_id, x_id) → padre(tenant_id, id)`.
3. `tenant_id` obligatorio en la hija: con `MATCH SIMPLE`, un nulo en cualquiera de las dos columnas desactiva la comprobación.
4. `ON DELETE RESTRICT`. Un `SET NULL` normal también vaciaría `tenant_id`.
5. Índice `(tenant_id, x_id)` en la hija: PostgreSQL no indexa las FK por sí solo.
6. Las 24 FK a `usuarios` siguen simples; el caso de uso comprueba la membresía.

### C-3. `Ref` que faltan

- **Tablas:** `documentos.documentos_empleado`, `documentos.accesos_documento`, `rh.decisiones_revision_asistencia`, `rh.evidencias_revision_asistencia`.
- **Problema:** Columnas con forma de FK y sin `Ref` (H-04, ALTA).
- **Compatible con el DBML:** Sí: solo añade `Ref`.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** Añadir las seis FK de la auditoría §4.3. La de `archivo_id` es compuesta; las cinco de usuario, simples.

### C-4. Regla de obligatoriedad

- **Tablas:** Todas.
- **Problema:** Nulabilidad sin definir (H-05, ALTA).
- **Compatible con el DBML:** Sí: concreta lo que el DBML no dice.
- **Requiere:** ADR (técnico); cada módulo revisa su lista.

**Cambio propuesto:** `NOT NULL` por defecto en PK, `tenant_id`, `creado_en` (con `DEFAULT now()`), en la FK al padre del que depende la fila y en su estado o tipo. El resto, opcional hasta que el `spec.md` del módulo diga otra cosa. Excepciones de `tenant_id`: C-16.

### C-5. `unique` de identidad, dinero y secretos

- **Tablas:** Las marcadas «crítica» en la auditoría §4.5.
- **Problema:** Falta `unique` en claves de identidad, idempotencia o secreto (H-06, ALTA).
- **Compatible con el DBML:** Sí: solo añade restricciones.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** Crear los índices únicos de esa tabla. Las claves opcionales, con índice parcial.

### C-6. `unique` de catálogos, versiones e hijas

- **Tablas:** Las marcadas «natural» en la auditoría §4.5.
- **Problema:** Falta `unique` en claves naturales de catálogos, versiones e hijas (H-07, MEDIA).
- **Compatible con el DBML:** Sí: solo añade restricciones.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** Crear los índices únicos de esa tabla. Los de `empleados` y `empresas` esperan a DA-11.

### C-7. Vigencias

- **Tablas:** Las 28 tablas de la auditoría §4.8.
- **Problema:** Vigencias sin regla de solape ni de extremo (H-08, MEDIA).
- **Compatible con el DBML:** Sí; la exclusión va en SQL, fuera de `schema.prisma`.
- **Requiere:** ADR (técnico).

**Cambio propuesto:**

1. Convención `[desde, hasta)`: fin exclusivo y nulo si sigue vigente, como ya indica `etapas_normativas_jornada`.
2. `CHECK (hasta IS NULL OR hasta > desde)`.
3. Restricción de exclusión por ámbito donde el backlog prohíbe solapes (DB-08-002, DB-16-003, DB-17-002).
4. Donde el usuario ve un «último día» inclusivo, la API convierte.

### C-8. Romper el ciclo de tarifas

- **Tablas:** `comercial.suscripciones`, `comercial.tarifas_contratadas`.
- **Problema:** Ciclo entre `suscripciones` y `tarifas_contratadas` (H-09, ALTA).
- **Compatible con el DBML:** Sí: conserva las columnas.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** Crear `suscripciones` sin la FK de `tarifa_contratada_actual_id`, crear `tarifas_contratadas` y añadir después la FK `(tenant_id, id, tarifa_contratada_actual_id) → tarifas_contratadas(tenant_id, suscripcion_id, id)`. Exige `UNIQUE (tenant_id, suscripcion_id, id)` en `tarifas_contratadas` e impide apuntar a la tarifa de otra suscripción.

### C-9. Alcance de la suscripción

- **Tablas:** `comercial.suscripciones`, `suscripcion_empresas`, `suscripcion_items`, `tarifas_contratadas`, `acuerdos_comerciales`, `renovacion_detalle_empresas`.
- **Problema:** Alcance de la suscripción sin decidir (tenant o empresa) (H-10, BLOQUEANTE).
- **Compatible con el DBML:** Sí en ambos casos.
- **Requiere:** **DECISIÓN ABIERTA** DA-1 + ADR.

**Cambio propuesto:** **No se decide aquí.** Si se confirma «por tenant»: `alcance` solo admite `tenant`, `empresa_id` queda nulo en `suscripciones` y habrá una única suscripción vigente por tenant. Si se admiten ambas: `CHECK` que ligue `alcance` con `empresa_id` y regla de exclusividad.

### C-10. Completar `roles`

- **Tablas:** `plataforma.roles`.
- **Problema:** `roles` no puede guardar el `Role` del contrato (H-11, BLOQUEANTE).
- **Compatible con el DBML:** No: añade tres columnas.
- **Requiere:** ADR (amplía ADR-008).

**Cambio propuesto:**

1. Añadir `descripcion text`, `activo boolean NOT NULL DEFAULT true` y `actualizado_en timestamptz`.
2. `tenant_id NOT NULL`: los roles de sistema de tenant se copian al crear cada tenant con `es_sistema = true`, como ya suponen el contrato y `RoleRecord`. Así la FK compuesta funciona.
3. `type` sale de `es_sistema`; `scope` es siempre `tenant` en esta tabla.
4. `codigo` identifica al rol administrador para `RBAC_LAST_ADMIN`; queda nulo en los personalizados.

### C-11. Alcance de empresa en membresías e invitaciones

- **Tablas:** `plataforma.membresias_tenant`, `plataforma.invitaciones` y dos tablas nuevas.
- **Problema:** No hay dónde guardar las empresas de una membresía (H-12, BLOQUEANTE); La invitación no lleva alcance de empresa (H-50, BLOQUEANTE).
- **Compatible con el DBML:** No: añade columnas y dos tablas.
- **Requiere:** ADR (amplía ADR-008). La regla de negocio sigue en D-11.

**Cambio propuesto:**

1. En ambas tablas, `alcance_empresas text NOT NULL` con `CHECK` en (`todas`, `restringida`) y **sin** valor por defecto, para que nadie quede sin restricción por omisión.
2. Tabla `plataforma.membresia_empresas (tenant_id, membresia_id, empresa_id, creado_en)`, PK `(tenant_id, membresia_id, empresa_id)` y FK compuestas.
3. Tabla equivalente `plataforma.invitacion_empresas`.
4. `restringida` sin filas se lee como `restricted` vacío, que ya responde `403`.
5. Como `rh.empresas` es P3, las tablas puente se crean en P3; hasta entonces solo se admite `todas`.

### C-12. Roles de plataforma

- **Tablas:** `plataforma.administradores_plataforma`.
- **Problema:** Roles de plataforma como texto libre (H-13, ALTA).
- **Compatible con el DBML:** Sí.
- **Requiere:** **DECISIÓN ABIERTA** DA-4 + ADR.

**Cambio propuesto:** Recomendado: `rol_plataforma` como clave de un catálogo en código; el adaptador usa `administradores_plataforma.id` como `membershipId`. Un rol de plataforma no se guarda en `plataforma.roles`, lo que separa los datos como pide DB-05-002.

### C-13. Catálogo de permisos y autor de la asignación

- **Tablas:** `plataforma.permisos`, `rol_permisos`, `membresia_roles`.
- **Problema:** `permisos` frente al catálogo en código (H-14, MEDIA); La asignación de rol no guarda quién la hizo (H-15, BLOQUEANTE).
- **Compatible con el DBML:** Parcial: añade una columna.
- **Requiere:** ADR (amplía ADR-008).

**Cambio propuesto:**

1. `libs/authz` es la fuente; un seed determinista refleja sus claves en `permisos`.
2. Los permisos retirados no se borran: el código ya los ignora y §11.5 impide asignarlos.
3. `rol_permisos.permiso_id` con `ON DELETE RESTRICT`.
4. Añadir `asignado_por_usuario_id uuid` a `membresia_roles`, con FK a `usuarios`.

### C-14. Sesiones, desafíos y MFA

- **Tablas:** `plataforma.sesiones_auth`, `desafios_auth`, `usuarios`.
- **Problema:** Tablas de sesión y desafíos sujetas a ADR-004 (H-16, BLOQUEANTE); Hash de códigos cortos (H-17, MEDIA); `usuarios` sin marca de correo verificado (H-18, MEDIA).
- **Compatible con el DBML:** No: requiere columnas y tablas nuevas.
- **Requiere:** **DECISIÓN ABIERTA** DA-2 = ADR-004.

**Cambio propuesto:** No migrar las dos primeras hasta cerrar ADR-004. Ese ADR debe fijar: qué guarda `refresh_hash`, último uso y dispositivo, tablas de factores MFA y códigos de recuperación, y HMAC con clave del servidor para los OTP. `usuarios` puede migrarse antes; `email_verificado_en` es una columna que se añade.

### C-15. Clases de RLS y roles de BD

- **Tablas:** Todas.
- **Problema:** Datos sensibles sin bypass de plataforma (H-19, ALTA); Tablas de plataforma sin `tenant_id` (H-20, ALTA).
- **Compatible con el DBML:** Sí.
- **Requiere:** ADR (X-P0-04).

**Cambio propuesto:**

1. `ENABLE` y `FORCE ROW LEVEL SECURITY` en las tablas con RLS, sin `BYPASSRLS`.
2. **tenant:** `tenant_id` igual al tenant de la transacción, en `USING` y `WITH CHECK`; sin tenant fijado, cero filas.
3. **tenant, sin bypass de plataforma:** igual que la anterior, y además el rol de BD de plataforma no recibe `GRANT` ni política.
4. **plataforma:** política propia por tabla. La búsqueda de usuario previa al login pasa por una función acotada, no por acceso libre.
5. **ninguna:** catálogos globales; la aplicación solo tiene `SELECT`.
6. RLS no sustituye a RBAC ni al filtro por empresa.

### C-16. Filas sin tenant

- **Tablas:** `plataforma.auditoria_eventos`, `comunicaciones.mensajes`, `comunicaciones.consumos_comunicacion`.
- **Problema:** Filas legítimas sin tenant (H-21, ALTA).
- **Compatible con el DBML:** Parcial: añade dos columnas.
- **Requiere:** ADR (junto con la spec de 12-audit).

**Cambio propuesto:**

1. `tenant_id` opcional solo en estas tres tablas; el resto, `NOT NULL`.
2. Las filas sin tenant solo son visibles para la plataforma.
3. `mensajes.usuario_id uuid` opcional.
4. `auditoria_eventos.request_id text`, que forma parte del evento en el contrato §11.2.
5. Una FK compuesta no se comprueba si `tenant_id` es nulo. Por eso, en `mensajes`, `CHECK`: sin tenant, `empleado_id` y `plantilla_id` también son nulos. En `consumos_comunicacion`, trigger que exija el mismo tenant que su mensaje.

### C-17. Catálogos por tenant

- **Tablas:** Las nueve tablas de H-22 en la auditoría §4.1.
- **Problema:** Catálogos de tenant que parecen globales (H-22, MEDIA).
- **Compatible con el DBML:** Sí.
- **Requiere:** **DECISIÓN ABIERTA** DA-5.

**Cambio propuesto:** Recomendado: `tenant_id NOT NULL` y seed al crear el tenant. No admitir filas con `tenant_id` nulo mientras no se decida.

### C-18. Estados y tipos

- **Tablas:** 12 columnas documentadas y 99 sin documentar.
- **Problema:** Estados y tipos como texto libre (H-23, MEDIA).
- **Compatible con el DBML:** Sí para las documentadas.
- **Requiere:** ADR (técnico) para las documentadas; **DECISIÓN ABIERTA** DA-6 para el resto.

**Cambio propuesto:**

1. Las documentadas: `enum` de Prisma con los valores exactos de la nota.
2. `tipos_jornada.codigo` no es un enum: es un catálogo editable por tenant.
3. `estado` en las tres tablas de domicilio es la entidad federativa, no un estado de proceso.
4. Las no documentadas siguen como `text` hasta que cada módulo cierre su lista.

### C-19. Marcas de tiempo

- **Tablas:** Tablas editables; `rh.empleados`; `documentos.accesos_documento`; `rh.etapas_normativas_jornada`.
- **Problema:** Sin `actualizado_en` (H-24, MEDIA); Tablas sin `creado_en` (H-47, BAJA).
- **Compatible con el DBML:** No: añade columnas y renombra una.
- **Requiere:** ADR (técnico).

**Cambio propuesto:**

1. Añadir `actualizado_en timestamptz NOT NULL` a las tablas que se editan, y no a las de solo inserción de C-21.
2. Renombrar `ultima_actualizacion_en` a `actualizado_en`.
3. Añadir `creado_en` a las dos tablas que no lo tienen.
4. Sin borrado lógico genérico: usar `activo`, `estado` o vigencias, que ya existen.

### C-20. Un solo registro de archivos

- **Tablas:** Las seis tablas de la auditoría §4.6.
- **Problema:** Archivos fuera de `documentos.archivos` (H-25, ALTA).
- **Compatible con el DBML:** No: cambia columnas.
- **Requiere:** ADR.

**Cambio propuesto:** Sustituir cada `*_storage_key` por `archivo_id uuid` con FK compuesta a `documentos.archivos`. En `contratos` basta con conservar `escrito_firmado_archivo_id`. `empresas.logo_object_key` puede quedarse: no es sensible.

### C-21. Tablas de solo inserción

- **Tablas:** `auditoria_eventos`, `movimientos_cupo`, `tarifas_contratadas`, `marcajes`, `movimientos_saldo`, `decisiones_revision_asistencia`, `accesos_documento`; `versiones_horario` una vez publicada.
- **Problema:** Registros inmutables sin protección (H-26, MEDIA).
- **Compatible con el DBML:** Sí: permisos y triggers.
- **Requiere:** ADR (técnico).

**Cambio propuesto:**

1. El rol de la aplicación solo recibe `SELECT` e `INSERT`.
2. En `tarifas_contratadas`, `UPDATE` solo de `vigente_hasta`.
3. En `versiones_horario`, trigger que rechaza cambios de contenido si `estado = publicada`.

### C-22. Claves idempotentes

- **Tablas:** `rh.marcajes`, `comunicaciones.mensajes`, `comercial.movimientos_cupo`.
- **Problema:** Idempotencia sin columna (H-27, ALTA).
- **Compatible con el DBML:** No: añade una columna en tres tablas.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** Añadir `idempotency_key text NOT NULL` y `UNIQUE (tenant_id, idempotency_key)`, igual que en `cambios_suscripcion`. En `mensajes`, además, índice único para las filas sin tenant.

### C-23. Tabla outbox

- **Tablas:** Tabla nueva.
- **Problema:** No hay tabla outbox (H-43, ALTA).
- **Compatible con el DBML:** No: tabla nueva.
- **Requiere:** ADR (desbloquea BE-01-011).

**Cambio propuesto:** ADR específico con la tabla mínima: id, tenant opcional, tipo, carga sin datos sensibles, creado, publicado, intentos y último error. RLS de plataforma: solo la lee el worker.

### C-24. Horarios solo versionados

- **Tablas:** `rh.horarios`, `horario_tramos`, `asignaciones_jornada`, `contratos`, `reglas_jornada`.
- **Problema:** Horarios: columnas antiguas y versionadas a la vez (H-28, ALTA); Tipo de jornada en varias representaciones (H-35, MEDIA).
- **Compatible con el DBML:** No: retira columnas.
- **Requiere:** ADR con revisión de 17-schedules.

**Cambio propuesto:**

Al no haber datos previos, no crear las columnas antiguas:

1. `horario_tramos`: sin `horario_id` ni `dia_semana`; `horario_dia_id NOT NULL`. `descanso_minutos` pasa a `pausas_horario`.
2. `asignaciones_jornada`: sin `horario_id`; `version_horario_id NOT NULL`.
3. `horarios`: sin `tipo_jornada` ni `horas_semanales_objetivo`, que ya están en la versión.
4. `contratos` y `reglas_jornada`: aclarar si guardan la categoría legal o la etiqueta operativa.

### C-25. Granularidad de asistencias

- **Tablas:** `rh.asistencias`, y por dependencia `horas_extra` y `solicitudes_revision_asistencia`.
- **Problema:** Granularidad de `asistencias` sin definir (H-29, BLOQUEANTE).
- **Compatible con el DBML:** Por día, sí; por turno, añade una columna.
- **Requiere:** **DECISIÓN ABIERTA** DA-3.

**Cambio propuesto:** **No se decide aquí.** Por día: `UNIQUE (tenant_id, empleado_id, fecha_jornada)`. Por turno: añadir `turno_programado_id` y usarlo en la clave.

### C-26. Tolerancias

- **Tablas:** `rh.politicas_tolerancia`, `rh.horarios`.
- **Problema:** Tolerancia definida en dos sitios y sin prioridad (H-30, ALTA).
- **Compatible con el DBML:** No: mueve y añade columnas.
- **Requiere:** **DECISIÓN ABIERTA** DA-7 + ADR.

**Cambio propuesto:** Retirar los minutos de tolerancia de `horarios`. **La prioridad no se decide aquí.** Si se confirman los cuatro alcances de BE-19-001, añadir `centro_trabajo_id` y `empleado_id` con un `CHECK` de alcance único.

### C-27. Fuente de la jefatura

- **Tablas:** `rh.relaciones_reporte`, `rh.asignaciones_puesto`, `rh.departamentos`.
- **Problema:** Jefatura definida en varios sitios (H-31, MEDIA).
- **Compatible con el DBML:** Parcial: retira una columna.
- **Requiere:** **DECISIÓN ABIERTA** DA-8.

**Cambio propuesto:** Si se confirma `relaciones_reporte` como fuente: no crear `jefe_empleado_id`, `CHECK (empleado_subordinado_id <> empleado_supervisor_id)` y un solo `principal` vigente por subordinado.

### C-28. Corrección y revisión

- **Tablas:** `rh.solicitudes_correccion_marcaje`, `rh.solicitudes_revision_asistencia`.
- **Problema:** Dos flujos para corregir asistencia (H-32, MEDIA).
- **Compatible con el DBML:** Sí.
- **Requiere:** **DECISIÓN ABIERTA** DA-9.

**Cambio propuesto:** Mantener las dos tablas tal cual y definir en las specs de 18 y 19 cuándo se usa cada una.

### C-29. Registro patronal y centro

- **Tablas:** `rh.centros_trabajo`, `rh.registros_patronales`.
- **Problema:** Registro patronal y centro se apuntan entre sí (H-33, ALTA).
- **Compatible con el DBML:** Parcial: omite una columna.
- **Requiere:** **DECISIÓN ABIERTA** DA-10.

**Cambio propuesto:** Mientras no se decida: conservar el `Ref` de `centros_trabajo` y no crear `registros_patronales.centro_trabajo_id`. Si la relación es de muchos a muchos, hace falta una tabla puente con vigencia.

### C-30. Columnas duplicadas

- **Tablas:** `rh.empresas`, `centros_trabajo`, `domicilios_empleado`, `contratos`.
- **Problema:** Datos duplicados en la misma tabla (H-34, MEDIA).
- **Compatible con el DBML:** No: retira tres columnas.
- **Requiere:** ADR.

**Cambio propuesto:** Conservar `representante_legal_nombre` y las columnas de dirección estructuradas; no crear `representante_legal` ni `direccion_mexicana`. El duplicado de `contratos` lo resuelve C-20.

### C-31. Moneda de los importes

- **Tablas:** Las 9 tablas de la auditoría §4.6.
- **Problema:** Importes sin moneda (H-36, MEDIA).
- **Compatible con el DBML:** No: añade una columna.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** Añadir `moneda char(3) NOT NULL` con `CHECK (moneda ~ '^[A-Z]{3}$')`. En `escalas_empleados` puede heredarse de `precios_plan`. Conservar `bigint` en centavos para lo comercial y `numeric` para RH.

### C-32. Tipos y nombres

- **Tablas:** PK de todas; tres tablas con `*_en` de tipo `date`.
- **Problema:** PK de dos tipos y sin generador (H-46, BAJA); Columnas `*_en` de tipo `date` (H-37, BAJA).
- **Compatible con el DBML:** Parcial: renombra cuatro columnas.
- **Requiere:** ADR (técnico).

**Cambio propuesto:**

1. Conservar `uuid` y `bigint` como están, con `DEFAULT gen_random_uuid()` y `GENERATED ALWAYS AS IDENTITY`.
2. La API expone los `bigint` como texto opaco.
3. Renombrar las cuatro columnas a `fecha_*`.

### C-33. Cifrado e identificadores

- **Tablas:** `rh.perfiles_salud`, `cuentas_bancarias_empleado`, `empleados`, `empresas`, `plataforma.perfiles_biometricos_faciales`.
- **Problema:** Cifrado sin versión de clave (H-38, MEDIA); CURP, RFC y NSS en claro (H-39, MEDIA).
- **Compatible con el DBML:** No: añade columnas.
- **Requiere:** ADR; **DECISIÓN ABIERTA** DA-12.

**Cambio propuesto:** Añadir `clave_version` donde ya hay cifrado. **Cifrar CURP, RFC y NSS no se decide aquí.**

### C-34. Referencia del marcaje

- **Tablas:** `rh.marcajes`.
- **Problema:** Referencias polimórficas (H-40, MEDIA).
- **Compatible con el DBML:** Sí.
- **Requiere:** ADR (técnico).

**Cambio propuesto:** `CHECK` de `referencia_tipo` cuando 18-attendance cierre la lista, y validar tenant y existencia en el caso de uso. Las coordenadas usadas ya quedan copiadas en la fila.

### C-35. Unicidad de personas y empresas

- **Tablas:** `rh.empleados`, `rh.empresas`.
- **Problema:** Unicidad de personas y empresas (H-42, MEDIA).
- **Compatible con el DBML:** Sí.
- **Requiere:** **DECISIÓN ABIERTA** DA-11.

**Cambio propuesto:** **No se decide aquí.** Interino: solo `UNIQUE (tenant_id, empresa_id, numero_empleado)` e índice no único por RFC y CURP dentro del tenant.

### C-36. Coherencia de empresa

- **Tablas:** 28 tablas sin `empresa_id` y 7 con ambas.
- **Problema:** Coherencia de empresa sin garantía (H-41, MEDIA).
- **Compatible con el DBML:** Sí.
- **Requiere:** **DECISIÓN ABIERTA** DA-13.

**Cambio propuesto:** **No se decide aquí.** Interino: validar en el caso de uso y resolver la empresa por `JOIN` con `empleados`.

### C-37. Evidencia de ausencias e incidentes

- **Tablas:** `rh.solicitudes_tiempo`, `rh.incidentes_laborales`.
- **Problema:** Ausencias e incidentes sin vínculo documental (H-45, MEDIA).
- **Compatible con el DBML:** No: añade columnas.
- **Requiere:** **DECISIÓN ABIERTA** DA-14 + ADR.

**Cambio propuesto:** Añadir en P6 el vínculo a un documento, la fecha de decisión y el enlace entre incidente e incapacidad.

### C-38. Acceso de soporte

- **Tablas:** `plataforma.accesos_soporte`.
- **Problema:** Acceso de soporte sin límites explícitos (H-51, MEDIA).
- **Compatible con el DBML:** No: añade una columna.
- **Requiere:** **DECISIÓN ABIERTA** DA-15 + ADR.

**Cambio propuesto:** `fin_en NOT NULL` con `CHECK (fin_en > inicio_en)` y nueva columna `revocado_en`. Las tablas «sin bypass de plataforma» quedan fuera de cualquier nivel.

### C-39. Solape de salarios

- **Tablas:** `rh.salarios`.
- **Problema:** Solape de salario general y por puesto (H-52, MEDIA).
- **Compatible con el DBML:** Sí.
- **Requiere:** **DECISIÓN ABIERTA** DA-16.

**Cambio propuesto:** **No se decide aquí.** Interino: exclusión por `(tenant_id, empleado_id, asignacion_puesto_id)`, tratando el nulo como «general».

### C-40. FK entre fases

- **Tablas:** Los 14 `Ref` de `ORDEN_ESQUEMAS.md` §4.
- **Problema:** FK hacia tablas de una fase posterior (H-48, ALTA).
- **Compatible con el DBML:** Sí.
- **Requiere:** ADR (técnico, X-P0-03).

**Cambio propuesto:** Crear la columna opcional con su tabla y añadir la FK en la migración que crea la tabla destino. Hasta entonces, un `CHECK (columna IS NULL)` impide guardar referencias sin comprobar.

### C-41. Seed normativo

- **Tablas:** `rh.normas_laborales`, `rh.etapas_normativas_jornada`.
- **Problema:** Límites legales por validar (H-49, MEDIA).
- **Compatible con el DBML:** Sí.
- **Requiere:** **DECISIÓN ABIERTA** DA-17.

**Cambio propuesto:** Crear las tablas sin sembrar valores.

### C-42. Funciones sin tabla y retención

- **Tablas:** Tablas nuevas de 07, 14, 24 y 28.
- **Problema:** Funciones del backlog sin tabla (H-44, MEDIA); Datos personales técnicos sin retención (H-53, BAJA).
- **Compatible con el DBML:** No: tablas nuevas.
- **Requiere:** ADR por módulo.

**Cambio propuesto:** No crear nada ahora. Cada módulo propone su ADR al llegar su fase, con el plazo de conservación de IP y cargas de webhook. Nómina y CRM siguen fuera (P9 y P10).

### C-43. Modelo comercial de comunicaciones

- **Tablas:** `comunicaciones.tarifas_comunicacion`, `paquetes_comunicacion`, `consumos_comunicacion`, `compras_paquete_comunicacion`.
- **Problema:** Modelo comercial de comunicaciones sin decidir (D-13) (H-54, BLOQUEANTE).
- **Compatible con el DBML:** Por tenant, sí; por empresa, añade columnas. La cuota no está en el DBML.
- **Requiere:** **DECISIÓN ABIERTA** DA-18 (= D-13) + ADR.

**Cambio propuesto:**

**No se decide aquí.** Interino: no migrar estas tablas.

1. Si se cobra por tenant: se quedan como están, más los cambios técnicos.
2. Si se cobra por empresa: añadir `empresa_id bigint` con FK compuesta a `consumos_comunicacion` y `compras_paquete_comunicacion`, y decidir si las tarifas también varían por empresa.
3. En ambos casos, definir dónde se guarda la cuota.

### C-44. Completar `mensajes`

- **Tablas:** `comunicaciones.mensajes`.
- **Problema:** `mensajes` no puede guardar el `NotificationMessage` del contrato (H-55, BLOQUEANTE).
- **Compatible con el DBML:** No: añade tres columnas.
- **Requiere:** ADR (técnico), con revisión de 07-notifications.

**Cambio propuesto:**

1. Añadir `intentos integer NOT NULL DEFAULT 0` y `tipo_evento text NOT NULL`, el mismo nombre que usa `preferencias_notificacion`.
2. Añadir `entregado_en timestamptz` para `deliveredAt` y dejar `recibido_en` para mensajes entrantes.
3. `retryable` se calcula; no se guarda.

## 4. Qué se puede hacer tras aprobar los cambios técnicos

1. **P1 sin auth:** `tenants`, `configuraciones_tenant`, `usuarios`, `membresias_tenant`, roles y permisos, con C-1, C-2, C-4, C-5, C-10, C-11, C-13, C-15, C-40.
2. **Auth:** cuando se cierre ADR-004 (DA-2). **Correo transaccional (P1):** `canales_comunicacion`, `plantillas_mensaje`, `preferencias_notificacion` y `mensajes`, con C-44, C-16 y C-22.
3. **P2:** catálogo de planes y precios ya; suscripciones, tras DA-1; tarifas, paquetes, compras y consumo de comunicaciones, tras DA-18 (D-13).
4. **P3 en adelante:** cada módulo, con sus decisiones abiertas resueltas.

## 5. Por verificar en DB-01-001

Depende de la versión de Prisma que se fije en BE-01-006, que aún no está en `package.json`:

- relaciones compuestas que comparten `tenant_id`, sobre todo las opcionales;
- varios esquemas de PostgreSQL en un mismo `schema.prisma`;
- qué va en SQL dentro de la migración: RLS, `CHECK`, exclusiones, índices parciales y por expresión, y triggers.
