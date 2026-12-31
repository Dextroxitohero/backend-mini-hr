# Auditoría del DBML v3.5 (X-P0-02)

Auditoría de las 111 tablas de `db/mini-hr-v3.5.dbml` (repo checador), previa a Prisma y SQL.
Solo documenta: no cambia el DBML, no es una migración y no aprueba nada.

- **Fuente:** `db/mini-hr-v3.5.dbml`, SHA-256 `a4f53f0d2254bac30c5de77670a6bf4edf982cd31f26476944362f37df914726`. «L123» es la línea 123 de ese archivo.
- **Documentos hermanos:** [cambios propuestos](PROPUESTA_CAMBIOS_DBML.md) (`C-n`, `DA-n`) y [orden de creación](ORDEN_ESQUEMAS.md).
- **Comparación con Prisma:** no hay `schema.prisma`. Aquí «diferencia» es lo que falta decidir o ajustar para generarlo sin inventar nada.

## 1. Resultado

**El DBML no se puede migrar completo todavía.** Hay 55 hallazgos: 9 BLOQUEANTE, 17 ALTA, 25 MEDIA, 4 BAJA.
Los nueve bloqueantes detienen 18 tablas. Otras 14 dependen de ellas por un `Ref`, directo o indirecto, y deben esperar o aplazar esa FK: `plataforma.rol_permisos`, `plataforma.accesos_soporte`, `comercial.precios_acuerdo`, `comercial.cambios_suscripcion`, `comercial.movimientos_cupo`, `comercial.facturas_suscripcion`, `comercial.pagos_suscripcion`, `comercial.cfdis_suscripcion`, `rh.horas_extra`, `rh.aprobaciones_horas_extra`, `rh.solicitudes_revision_asistencia`, `rh.decisiones_revision_asistencia`, `rh.evidencias_revision_asistencia`, `comercial.renovaciones_suscripcion`. Las 79 restantes se pueden migrar cuando se aprueben los cambios técnicos; donde hay una decisión abierta, con su recomendación provisional.

| Bloqueante | Qué falta | Tablas detenidas | Lo resuelve |
|---|---|---|---|
| H-10 | Alcance de la suscripción sin decidir (tenant o empresa) | `comercial.suscripciones`, `comercial.suscripcion_empresas`, `comercial.suscripcion_items`, `comercial.tarifas_contratadas`, `comercial.acuerdos_comerciales`, `comercial.renovacion_detalle_empresas` | DA-1 · C-9 |
| H-11 | `roles` no puede guardar el `Role` del contrato | `plataforma.roles` | C-10 |
| H-12 | No hay dónde guardar las empresas de una membresía | `plataforma.membresias_tenant` | C-11 |
| H-15 | La asignación de rol no guarda quién la hizo | `plataforma.membresia_roles` | C-13 |
| H-16 | Tablas de sesión y desafíos sujetas a ADR-004 | `plataforma.sesiones_auth`, `plataforma.desafios_auth` | DA-2 · C-14 |
| H-29 | Granularidad de `asistencias` sin definir | `rh.asistencias` | DA-3 · C-25 |
| H-50 | La invitación no lleva alcance de empresa | `plataforma.invitaciones` | C-11 |
| H-54 | Modelo comercial de comunicaciones sin decidir (D-13) | `comunicaciones.tarifas_comunicacion`, `comunicaciones.paquetes_comunicacion`, `comunicaciones.consumos_comunicacion`, `comunicaciones.compras_paquete_comunicacion` | DA-18 · C-43 |
| H-55 | `mensajes` no puede guardar el `NotificationMessage` del contrato | `comunicaciones.mensajes` | C-44 |

Lo que está bien: los 250 `Ref` apuntan a tablas y columnas que existen, con el mismo tipo en ambos lados y sin duplicados. No hay `float`, todos los instantes son `timestamptz` y no hay secretos en claro: contraseñas, tokens y CLABE tienen columnas de hash o cifrado.

## 2. Cómo leer la matriz

- **Severidad del hallazgo.**
  - BLOQUEANTE: la tabla no se puede crear bien todavía por una de dos causas. **(a)** Una decisión abierta cambia su clave, sus columnas o el significado de sus filas, y equivocarse obliga a rehacer datos. **(b)** No puede guardar un dato que ya exigen `contracts/API.md` o el modelo de `libs/authz`, aunque su sección siga en estado `propuesto`, y hace falta un ADR que añada columnas o tablas.
  - ALTA: hay solución técnica, o provisional segura, que debe entrar en la misma migración que la tabla o en la tarea que se indica. Incluye las columnas que pide solo el backlog.
  - MEDIA: conviene resolverlo al migrar su módulo.
  - BAJA: mejora de forma.
- **Severidad de la fila:** la mayor de los hallazgos que cita. «—» significa que no cita ninguno.
- **Hallazgos generales.** Para no repetirlos en cada fila, H-02, H-03, H-05, H-23, H-24, H-41, H-46, H-43 no se citan en la matriz ni cuentan en la severidad de la fila. **Se aplican igualmente.**
- **FK sal. / ent.:** `Ref` que salen de la tabla y que llegan a ella, incluidos los de `tenant_id`.
- **FK compuesta:** «hija» necesita FK `(tenant_id, x_id)`; «padre» necesita `UNIQUE (tenant_id, id)`.
- **RLS.** `tenant`: filtra por `tenant_id`. `tenant, sin bypass de plataforma`: además, ningún rol de plataforma la lee, tampoco SuperAdmin ni soporte. `plataforma`: política propia, porque no tiene `tenant_id`. `ninguna`: catálogo global de solo lectura para la aplicación.
- **Fechas y baja:** `creado_en` / `actualizado_en` / borrado lógico. Entre paréntesis, la columna que hoy hace de baja.

## 3. Matriz de tablas

### plataforma (19)

| Tabla | Módulo · fase | PK | `tenant_id` | FK sal. | FK ent. | FK compuesta | RLS | Datos sensibles | Fechas y baja | Hallazgos | Severidad |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `plataforma.tenants` (L9) | 03-tenants · P1 | `id` uuid | no | 0 | 36 | no | plataforma | — | sí / no / no | H-06, H-20. La política filtra por su propio `id`. | ALTA |
| `plataforma.configuraciones_tenant` (L20) | 03-tenants · P1 | `id` uuid | sí (L22) | 1 | 0 | no | tenant | — | sí / no / no | H-06. Los 14 días de trial y los de gracia no tienen valor por defecto. | ALTA |
| `plataforma.usuarios` (L30) | 04-users · P1 | `id` uuid | no | 0 | 27 | no | plataforma | credenciales, personales | sí / no / no | H-06, H-18, H-20 | ALTA |
| `plataforma.membresias_tenant` (L40) | 04-users · P1 | `id` uuid | sí (L42) | 3 | 2 | sí: hija y padre | tenant | — | sí / no / no | H-06, H-12, H-48 (L1548) | BLOQUEANTE |
| `plataforma.roles` (L49) | 05-rbac · P1 | `id` uuid | sí (L51) | 1 | 3 | sí: padre | tenant | — | sí / no / no | H-06, H-11 | BLOQUEANTE |
| `plataforma.permisos` (L58) | 05-rbac · P1 | `id` uuid | no | 1 | 1 | no | ninguna | — | sí / no / no | H-06, H-14, H-48 (L1549) | ALTA |
| `plataforma.rol_permisos` (L66) | 05-rbac · P1 | `id` uuid | sí, sin `Ref` (L68) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L68), H-06, H-14 | ALTA |
| `plataforma.membresia_roles` (L74) | 05-rbac · P1 | `id` uuid | sí, sin `Ref` (L76) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L76), H-06, H-15 | BLOQUEANTE |
| `plataforma.administradores_plataforma` (L82) | 05-rbac · P1 | `id` uuid | no | 1 | 2 | no | plataforma | — | sí / no / no (`activo`) | H-06, H-13, H-20. Su `id` haría de `membershipId` en plataforma. | ALTA |
| `plataforma.accesos_soporte` (L90) | 12-audit · P1 | `id` uuid | sí (L92) | 3 | 0 | sí: hija | tenant | — | sí / no / no | H-51 | MEDIA |
| `plataforma.auditoria_eventos` (L102) | 12-audit · P1 | `id` uuid | sí (L104) | 3 | 0 | no | tenant | posibles en `contexto` | sí / no / no | H-21, H-26. `request_id` y resultado solo caben en `contexto` (L111). | ALTA |
| `plataforma.modulos` (L115) | 08-plans-pricing · P2 | `id` uuid | no | 0 | 4 | no | ninguna | — | sí / no / no | H-07 | MEDIA |
| `plataforma.tenant_modulos` (L124) | 09-subscriptions · P2 | `id` uuid | sí (L126) | 2 | 0 | no | tenant | — | sí / no / no (`habilitado`) | H-08 (L130) | MEDIA |
| `plataforma.enrolamientos_faciales` (L1091) | 23-facial · P7 | `id` uuid | sí, sin `Ref` (L1093) | 2 | 1 | sí: hija y padre | tenant, **sin bypass de plataforma** | tokens, biométricos | sí / no / no | H-01 (L1093), H-06, H-19 | ALTA |
| `plataforma.perfiles_biometricos_faciales` (L1105) | 23-facial · P7 | `id` uuid | sí, sin `Ref` (L1107) | 2 | 1 | sí: hija y padre | tenant, **sin bypass de plataforma** | biométricos | sí / no / no (`revocado_en`) | H-01 (L1107), H-07, H-19, H-38 | ALTA |
| `plataforma.verificaciones_faciales` (L1119) | 23-facial · P7 | `id` uuid | sí, sin `Ref` (L1121) | 3 | 0 | sí: hija | tenant, **sin bypass de plataforma** | biométricos | sí / no / no | H-01 (L1121), H-19. `resultado` es dato biométrico derivado. | ALTA |
| `plataforma.invitaciones` (L1307) | 06-invitations · P1 | `id` uuid | sí, sin `Ref` (L1309) | 2 | 0 | sí: hija | tenant | tokens, personales | sí / no / no | H-01 (L1309), H-06, H-50 | BLOQUEANTE |
| `plataforma.desafios_auth` (L1320) | 02-auth · P1 | `id` uuid | no; `tenant_contexto_id` (L1322) | 2 | 0 | no | plataforma | credenciales, personales | sí / no / no | H-16, H-17, H-20. `destino` (L1325) guarda el correo o teléfono. | BLOQUEANTE |
| `plataforma.sesiones_auth` (L1333) | 02-auth · P1 | `id` uuid | no; `tenant_contexto_id` (L1335) | 2 | 0 | no | plataforma | tokens, personales | sí / no / no (`revocada_en`) | H-06, H-16, H-20, H-53 | BLOQUEANTE |

### comercial (19)

| Tabla | Módulo · fase | PK | `tenant_id` | FK sal. | FK ent. | FK compuesta | RLS | Datos sensibles | Fechas y baja | Hallazgos | Severidad |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `comercial.planes` (L135) | 08-plans-pricing · P2 | `id` uuid | no | 0 | 2 | no | ninguna | — | sí / no / no (`activo`) | H-07 | MEDIA |
| `comercial.precios_plan` (L144) | 08-plans-pricing · P2 | `id` uuid | no | 1 | 3 | no | ninguna | — | sí / no / no | H-07, H-08 (L154). Guarda precio sin IVA; el impuesto solo aparece al facturar. | MEDIA |
| `comercial.escalas_empleados` (L159) | 08-plans-pricing · P2 | `id` uuid | no | 1 | 0 | no | ninguna | — | sí / no / no | H-07, H-36 | MEDIA |
| `comercial.acuerdos_comerciales` (L169) | 08-plans-pricing · P2 | `id` uuid | sí (L171) | 4 | 2 | sí: hija y padre | tenant | financieros | sí / no / no | H-07, H-08 (L173), H-10, H-48 (L1668) | BLOQUEANTE |
| `comercial.precios_acuerdo` (L186) | 08-plans-pricing · P2 | `id` uuid | sí, sin `Ref` (L188) | 1 | 1 | sí: hija y padre | tenant | financieros | sí / no / no | H-01 (L188), H-07 | ALTA |
| `comercial.suscripciones` (L199) | 09-subscriptions · P2 | `id` uuid | sí (L201) | 5 | 7 | sí: hija y padre | tenant | financieros | sí / no / no (`cancelada_en`) | H-06, H-09, H-10, H-48 (L1784) | BLOQUEANTE |
| `comercial.suscripcion_items` (L220) | 09-subscriptions · P2 | `id` uuid | sí, sin `Ref` (L222) | 4 | 0 | sí: hija | tenant | financieros | sí / no / no (`activo`) | H-01 (L222), H-06, H-08 (L233), H-10, H-36, H-48 (L1671) | BLOQUEANTE |
| `comercial.cambios_suscripcion` (L237) | 09-subscriptions · P2 | `id` uuid | sí, sin `Ref` (L239) | 2 | 0 | sí: hija | tenant | financieros | sí / no / no | H-01 (L239), H-06, H-36 | ALTA |
| `comercial.movimientos_cupo` (L252) | 09-subscriptions · P2 | `id` uuid | sí, sin `Ref` (L254) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L254), H-26, H-27, H-48 (L1571) | ALTA |
| `comercial.stripe_clientes` (L264) | 10-billing-stripe · P2 | `id` uuid | sí (L266) | 1 | 0 | no | tenant | financieros | sí / no / no | H-06. Un cliente por tenant (BE-10-001): apoya la suscripción por tenant. | ALTA |
| `comercial.stripe_webhook_events` (L271) | 10-billing-stripe · P2 | `id` uuid | no | 0 | 0 | no | plataforma | financieros, personales | sí / no / no | H-06, H-20, H-53 | ALTA |
| `comercial.facturas_suscripcion` (L284) | 10-billing-stripe · P2 | `id` uuid | sí, sin `Ref` (L286) | 1 | 4 | sí: hija y padre | tenant | financieros | sí / no / no | H-01 (L286), H-06. Cambia de estado con cada webhook. | ALTA |
| `comercial.pagos_suscripcion` (L299) | 10-billing-stripe · P2 | `id` uuid | sí, sin `Ref` (L301) | 1 | 0 | sí: hija | tenant | financieros | sí / no / no | H-01 (L301), H-06, H-36 | ALTA |
| `comercial.cfdis_suscripcion` (L310) | 10-billing-stripe · P2 | `id` uuid | sí, sin `Ref` (L312) | 1 | 0 | sí: hija | tenant | financieros | sí / no / no (`cancelado_en`) | H-01 (L312), H-06, H-25 | ALTA |
| `comercial.modulos_plan` (L322) | 08-plans-pricing · P2 | `id` uuid | no | 2 | 0 | no | ninguna | — | sí / no / no | H-07 | MEDIA |
| `comercial.tarifas_contratadas` (L1268) | 08-plans-pricing · P2 | `id` uuid | sí, sin `Ref` (L1270) | 5 | 4 | sí: hija y padre | tenant | financieros | sí / no / no | H-01 (L1270), H-07, H-08 (L1285), H-09, H-10, H-26, H-48 (L1674) | BLOQUEANTE |
| `comercial.renovaciones_suscripcion` (L1290) | 09-subscriptions · P2 | `id` uuid | sí, sin `Ref` (L1292) | 3 | 1 | sí: hija y padre | tenant | financieros | sí / no / no | H-01 (L1292), H-06, H-36 | ALTA |
| `comercial.suscripcion_empresas` (L1463) | 09-subscriptions · P2 | `id` uuid | sí (L1465) | 3 | 0 | sí: hija | tenant | — | sí / no / no | H-08 (L1470), H-10, H-48 (L1779) | BLOQUEANTE |
| `comercial.renovacion_detalle_empresas` (L1475) | 09-subscriptions · P2 | `id` uuid | sí (L1477) | 4 | 0 | sí: hija | tenant | financieros | sí / no / no | H-06, H-10, H-36, H-48 (L1782) | BLOQUEANTE |

### rh (60)

| Tabla | Módulo · fase | PK | `tenant_id` | FK sal. | FK ent. | FK compuesta | RLS | Datos sensibles | Fechas y baja | Hallazgos | Severidad |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `rh.empresas` (L331) | 13-companies · P3 | `id` bigint | sí (L333) | 2 | 29 | sí: padre | tenant | fiscales, personales | sí / sí / no (`activa`) | H-34, H-39, H-42 | MEDIA |
| `rh.centros_trabajo` (L361) | 13-companies · P3 | `id` bigint | sí, sin `Ref` (L363) | 3 | 4 | sí: hija y padre | tenant | — | sí / no / no (`activo`) | H-01 (L363), H-07, H-33, H-34, H-48 (L1652) | ALTA |
| `rh.departamentos` (L389) | 15-organization · P4 | `id` bigint | sí, sin `Ref` (L391) | 4 | 3 | sí: hija y padre | tenant | — | sí / no / no (`activo`) | H-01 (L391), H-07, H-08 (L402), H-31 | ALTA |
| `rh.puestos` (L406) | 15-organization · P4 | `id` bigint | sí, sin `Ref` (L408) | 3 | 3 | sí: hija y padre | tenant | — | sí / no / no (`activo`) | H-01 (L408), H-07, H-08 (L419) | ALTA |
| `rh.empleados` (L423) | 16-employees · P4 | `id` bigint | sí (L425) | 4 | 40 | sí: hija y padre | tenant, **sin bypass de plataforma** | personales | sí / sí (`ultima_actualizacion_en`) / no (`fecha_baja`) | H-19, H-39, H-42 | ALTA |
| `rh.domicilios_empleado` (L453) | 16-employees · P4 | `id` bigint | sí, sin `Ref` (L455) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | personales | sí / no / no | H-01 (L455), H-08 (L462), H-19, H-34 | ALTA |
| `rh.contactos_emergencia` (L476) | 16-employees · P4 | `id` bigint | sí, sin `Ref` (L478) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | personales | sí / no / no | H-01 (L478), H-19 | ALTA |
| `rh.consentimientos_empleado` (L487) | 16-employees · P4 | `id` bigint | sí, sin `Ref` (L489) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | personales | sí / no / no (`revocado_en`) | H-01 (L489), H-19, H-25 | ALTA |
| `rh.contratos` (L499) | 16-employees · P4 | `id` bigint | sí, sin `Ref` (L501) | 4 | 0 | sí: hija | tenant, **sin bypass de plataforma** | personales | sí / no / no | H-01 (L501), H-07, H-08 (L504), H-19, H-25, H-34, H-35 | ALTA |
| `rh.asignaciones_puesto` (L518) | 15-organization · P4 | `id` bigint | sí, sin `Ref` (L520) | 7 | 6 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L520), H-08 (L523), H-31 | ALTA |
| `rh.horarios` (L535) | 17-schedules · P5 | `id` bigint | sí, sin `Ref` (L537) | 1 | 4 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L537), H-28, H-30, H-35 | ALTA |
| `rh.horario_tramos` (L547) | 17-schedules · P5 | `id` bigint | sí, sin `Ref` (L549) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L549), H-28 | ALTA |
| `rh.asignaciones_jornada` (L560) | 17-schedules · P5 | `id` bigint | sí, sin `Ref` (L562) | 6 | 4 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L562), H-08 (L568), H-28 | ALTA |
| `rh.marcajes` (L575) | 18-attendance · P5 | `id` bigint | sí, sin `Ref` (L577) | 3 | 5 | sí: hija y padre | tenant, **sin bypass de plataforma** | ubicación | sí / no / no | H-01 (L577), H-19, H-26, H-27, H-40. La ubicación del trabajador es dato personal. | ALTA |
| `rh.asistencias` (L600) | 18-attendance · P5 | `id` bigint | sí, sin `Ref` (L602) | 2 | 2 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L602), H-29 | BLOQUEANTE |
| `rh.horas_extra` (L620) | 18-attendance · P5 | `id` bigint | sí, sin `Ref` (L622) | 4 | 1 | sí: hija y padre | tenant, **sin bypass de plataforma** | financieros | sí / no / no | H-01 (L622), H-19, H-36 | ALTA |
| `rh.reglas_jornada` (L636) | 17-schedules · P5 | `id` bigint | sí (L638) | 2 | 1 | sí: padre | tenant | — | sí / no / no | H-08 (L641), H-22, H-35 | MEDIA |
| `rh.dias_festivos` (L653) | 17-schedules · P5 | `id` bigint | sí, sin `Ref` (L655) | 1 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L655), H-07, H-22 | ALTA |
| `rh.tipos_ausencia` (L664) | 21-hr-benefits · P6 | `id` bigint | sí (L666) | 1 | 1 | sí: padre | tenant | — | sí / no / no | H-07, H-22 | MEDIA |
| `rh.solicitudes_tiempo` (L675) | 21-hr-benefits · P6 | `id` bigint | sí, sin `Ref` (L677) | 3 | 1 | sí: hija y padre | tenant, **sin bypass de plataforma** | médicos | sí / no / no | H-01 (L677), H-19, H-45. `folio_incapacidad` (L683) es dato médico. | ALTA |
| `rh.tabla_vacaciones` (L688) | 21-hr-benefits · P6 | `id` bigint | sí (L690) | 1 | 0 | no | tenant | — | sí / no / no | H-07, H-08 (L695), H-22 | MEDIA |
| `rh.movimientos_saldo` (L701) | 21-hr-benefits · P6 | `id` bigint | sí, sin `Ref` (L703) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L703), H-06, H-26 | ALTA |
| `rh.salarios` (L714) | 16-employees · P4 | `id` bigint | sí, sin `Ref` (L716) | 4 | 0 | sí: hija | tenant, **sin bypass de plataforma** | financieros | sí / no / no | H-01 (L716), H-08 (L721), H-19, H-52 | ALTA |
| `rh.catalogo_beneficios` (L735) | 21-hr-benefits · P6 | `id` bigint | sí (L737) | 1 | 1 | sí: padre | tenant | — | sí / no / no | H-07 | MEDIA |
| `rh.beneficios_empleado` (L744) | 21-hr-benefits · P6 | `id` bigint | sí, sin `Ref` (L746) | 2 | 0 | sí: hija | tenant, **sin bypass de plataforma** | financieros | sí / no / no | H-01 (L746), H-08 (L750), H-19, H-36 | ALTA |
| `rh.catalogo_prestaciones` (L755) | 21-hr-benefits · P6 | `id` bigint | sí (L757) | 1 | 1 | sí: padre | tenant | — | sí / no / no | H-07, H-08 (L764), H-22 | MEDIA |
| `rh.pagos_prestacion` (L769) | 21-hr-benefits · P6 | `id` bigint | sí, sin `Ref` (L771) | 2 | 0 | sí: hija | tenant, **sin bypass de plataforma** | financieros | sí / no / no | H-01 (L771), H-19, H-36, H-37 | ALTA |
| `rh.afiliaciones` (L782) | 16-employees · P4 | `id` bigint | sí, sin `Ref` (L784) | 2 | 0 | sí: hija | tenant, **sin bypass de plataforma** | personales | sí / no / no (`fecha_baja`) | H-01 (L784), H-19 | ALTA |
| `rh.perfiles_salud` (L794) | 22-safety-training · P6 | `id` bigint | sí, sin `Ref` (L796) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | médicos | sí / sí / no | H-01 (L796), H-07, H-19, H-38 | ALTA |
| `rh.examenes_salud` (L803) | 22-safety-training · P6 | `id` bigint | sí, sin `Ref` (L805) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | médicos | sí / no / no | H-01 (L805), H-19, H-25, H-37. `resultado_aptitud` (L808) en claro; DB-22-003 pide no guardar diagnósticos. | ALTA |
| `rh.entregas_equipo` (L813) | 22-safety-training · P6 | `id` bigint | sí, sin `Ref` (L815) | 1 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L815), H-25, H-37 | ALTA |
| `rh.incidentes_laborales` (L825) | 22-safety-training · P6 | `id` bigint | sí, sin `Ref` (L827) | 2 | 0 | sí: hija | tenant, **sin bypass de plataforma** | médicos | sí / no / no | H-01 (L827), H-19, H-25, H-45. `descripcion` (L832) puede describir lesiones. | ALTA |
| `rh.cursos` (L838) | 22-safety-training · P6 | `id` bigint | sí (L840) | 1 | 1 | sí: padre | tenant | — | sí / no / no | H-07 | MEDIA |
| `rh.capacitaciones` (L847) | 22-safety-training · P6 | `id` bigint | sí, sin `Ref` (L849) | 1 | 1 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L849) | ALTA |
| `rh.participaciones_capacitacion` (L858) | 22-safety-training · P6 | `id` bigint | sí, sin `Ref` (L860) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L860), H-07 | ALTA |
| `rh.turnos_programados` (L868) | 17-schedules · P5 | `id` bigint | sí, sin `Ref` (L870) | 4 | 3 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L870), H-07 | ALTA |
| `rh.solicitudes_correccion_marcaje` (L884) | 19-reviews · P5 | `id` bigint | sí, sin `Ref` (L886) | 4 | 0 | sí: hija | tenant, **sin bypass de plataforma** | médicos | sí / no / no | H-01 (L886), H-19, H-32. `motivo` (L890) es texto libre y puede contener datos de salud. | ALTA |
| `rh.aprobaciones_horas_extra` (L897) | 18-attendance · P5 | `id` bigint | sí, sin `Ref` (L899) | 3 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L899) | ALTA |
| `rh.calendarios_laborales` (L909) | 17-schedules · P5 | `id` bigint | sí, sin `Ref` (L911) | 2 | 3 | sí: hija y padre | tenant | — | sí / no / no (`activo`) | H-01 (L911) | ALTA |
| `rh.registros_patronales` (L920) | 13-companies · P3 | `id` bigint | sí, sin `Ref` (L922) | 1 | 2 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L922), H-07, H-08 (L927), H-33 | ALTA |
| `rh.politicas_marcaje` (L1131) | 18-attendance · P5 | `id` bigint | sí, sin `Ref` (L1133) | 1 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L1133), H-08 (L1138). Alcance solo por empresa. | ALTA |
| `rh.sesiones_jornada` (L1143) | 18-attendance · P5 | `id` bigint | sí, sin `Ref` (L1145) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L1145) | ALTA |
| `rh.politicas_tolerancia` (L1167) | 19-reviews · P5 | `id` uuid | sí, sin `Ref` (L1169) | 3 | 1 | sí: hija y padre | tenant | — | sí / no / no | H-01 (L1169), H-08 (L1176), H-30 | ALTA |
| `rh.solicitudes_revision_asistencia` (L1182) | 19-reviews · P5 | `id` uuid | sí, sin `Ref` (L1184) | 5 | 2 | sí: hija y padre | tenant, **sin bypass de plataforma** | médicos | sí / no / no | H-01 (L1184), H-19, H-32. `motivo` (L1191) es texto libre y puede contener datos de salud. | ALTA |
| `rh.decisiones_revision_asistencia` (L1198) | 19-reviews · P5 | `id` uuid | sí, sin `Ref` (L1200) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | médicos | sí / no / no | H-01 (L1200), H-04 (L1202), H-19, H-26. `motivo_decision` (L1205) es texto libre y puede contener datos de salud. | ALTA |
| `rh.evidencias_revision_asistencia` (L1210) | 19-reviews · P5 | `id` uuid | sí, sin `Ref` (L1212) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-01 (L1212), H-04 (L1216) | ALTA |
| `rh.domicilios_fiscales_empresa` (L1220) | 13-companies · P3 | `id` uuid | sí, sin `Ref` (L1222) | 1 | 0 | sí: hija | tenant | fiscales | sí / no / no | H-01 (L1222), H-08 (L1234) | ALTA |
| `rh.datos_fiscales_empleado` (L1239) | 16-employees · P4 | `id` uuid | sí, sin `Ref` (L1241) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | fiscales, personales | sí / no / no | H-01 (L1241), H-08 (L1249), H-19 | ALTA |
| `rh.cuentas_bancarias_empleado` (L1254) | 16-employees · P4 | `id` uuid | sí, sin `Ref` (L1256) | 1 | 0 | sí: hija | tenant, **sin bypass de plataforma** | financieros, tokens | sí / no / no | H-01 (L1256), H-08 (L1263), H-19, H-38 | ALTA |
| `rh.tipos_jornada` (L1348) | 17-schedules · P5 | `id` uuid | sí (L1350) | 1 | 1 | sí: padre | tenant | — | sí / no / no (`activo`) | H-07, H-22 | MEDIA |
| `rh.versiones_horario` (L1358) | 17-schedules · P5 | `id` uuid | sí (L1360) | 7 | 6 | sí: hija y padre | tenant | — | sí / no / no | H-07, H-08 (L1367), H-26 | MEDIA |
| `rh.horario_dias` (L1379) | 17-schedules · P5 | `id` uuid | sí (L1381) | 2 | 2 | sí: hija y padre | tenant | — | sí / no / no | H-07 | MEDIA |
| `rh.pausas_horario` (L1390) | 17-schedules · P5 | `id` uuid | sí (L1392) | 2 | 0 | sí: hija | tenant | — | sí / no / no | Sin hallazgo propio | — |
| `rh.puesto_horarios` (L1403) | 15-organization · P4 | `id` uuid | sí (L1405) | 4 | 0 | sí: hija | tenant | — | sí / no / no | H-08 (L1410), H-48 (L1752) | ALTA |
| `rh.relaciones_reporte` (L1415) | 15-organization · P4 | `id` uuid | sí (L1417) | 7 | 0 | sí: hija | tenant | — | sí / no / no | H-08 (L1425), H-31 | MEDIA |
| `rh.conceptos_compensacion` (L1431) | 21-hr-benefits · P6 | `id` uuid | sí (L1433) | 2 | 1 | sí: hija y padre | tenant | — | sí / no / no (`activo`) | H-07 | MEDIA |
| `rh.movimientos_compensacion` (L1444) | 21-hr-benefits · P6 | `id` uuid | sí (L1446) | 7 | 0 | sí: hija | tenant, **sin bypass de plataforma** | financieros | sí / no / no | H-19 | ALTA |
| `rh.normas_laborales` (L1491) | 17-schedules · P5 | `id` uuid | no | 0 | 1 | no | ninguna | — | sí / no / no | H-49 | MEDIA |
| `rh.etapas_normativas_jornada` (L1504) | 17-schedules · P5 | `id` uuid | no | 1 | 5 | no | ninguna | — | no / no / no | H-07, H-08 (L1508), H-47, H-49 | MEDIA |
| `rh.transiciones_horario_norma` (L1525) | 17-schedules · P5 | `id` uuid | sí (L1527) | 10 | 0 | sí: hija | tenant | — | sí / no / no | Única tabla de tenant con obligatoriedad declarada. | — |

### comunicaciones (9)

| Tabla | Módulo · fase | PK | `tenant_id` | FK sal. | FK ent. | FK compuesta | RLS | Datos sensibles | Fechas y baja | Hallazgos | Severidad |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `comunicaciones.canales_comunicacion` (L935) | 07-notifications · P1 | `id` uuid | no | 0 | 5 | no | ninguna | — | sí / no / no (`habilitado`) | H-07 | MEDIA |
| `comunicaciones.plantillas_mensaje` (L943) | 07-notifications · P1 | `id` uuid | sí (L945) | 2 | 1 | sí: padre | tenant | — | sí / no / no | H-07, H-22 | MEDIA |
| `comunicaciones.preferencias_notificacion` (L955) | 07-notifications · P1 | `id` uuid | sí (L957) | 4 | 0 | sí: hija | tenant | — | sí / no / no | H-07, H-48 (L1638) | ALTA |
| `comunicaciones.mensajes` (L966) | 07-notifications · P1 | `id` uuid | sí (L968) | 4 | 1 | sí: hija y padre | tenant | personales | sí / no / no | H-06, H-21, H-27, H-48 (L1641), H-55. No tiene `usuario_id`: un correo a un usuario sin empleado no se puede vincular. | BLOQUEANTE |
| `comunicaciones.consumos_comunicacion` (L982) | 07-notifications · P1 | `id` uuid | sí (L984) | 2 | 0 | sí: hija | tenant | — | sí / no / no | H-06, H-21, H-54 | BLOQUEANTE |
| `comunicaciones.tarifas_comunicacion` (L994) | 07-notifications · P1 | `id` uuid | sí (L996) | 2 | 0 | no | tenant | — | sí / no / no | H-08 (L1001), H-22, H-54 | BLOQUEANTE |
| `comunicaciones.paquetes_comunicacion` (L1006) | 07-notifications · P1 | `id` uuid | no | 1 | 1 | no | ninguna | — | sí / no / no | H-07, H-54 | BLOQUEANTE |
| `comunicaciones.compras_paquete_comunicacion` (L1017) | 07-notifications · P1 | `id` uuid | sí (L1019) | 3 | 0 | sí: hija | tenant | — | sí / no / no | H-48 (L1647), H-54. `unidades_restantes` (L1021) es un saldo editable, con riesgo de carrera. | BLOQUEANTE |
| `comunicaciones.whatsapp_cuentas_empresa` (L1155) | 24-whatsapp · P8 | `id` uuid | sí, sin `Ref` (L1157) | 1 | 0 | sí: hija | tenant | personales | sí / no / no | H-01 (L1157), H-06, H-44 | ALTA |

### documentos (4)

| Tabla | Módulo · fase | PK | `tenant_id` | FK sal. | FK ent. | FK compuesta | RLS | Datos sensibles | Fechas y baja | Hallazgos | Severidad |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `documentos.tipos_documento` (L1028) | 20-documents · P4 | `id` uuid | sí, sin `Ref` (L1030) | 0 | 1 | sí: padre | tenant | — | sí / no / no (`activo`) | H-01 (L1030), H-07, H-22. `es_sensible` (L1035) no distingue lo médico de otros documentos. | ALTA |
| `documentos.archivos` (L1040) | 20-documents · P4 | `id` uuid | sí, sin `Ref` (L1042) | 1 | 3 | sí: padre | tenant, **sin bypass de plataforma** | médicos, personales | sí / no / no | H-01 (L1042), H-07, H-19. Puede contener archivos médicos. | ALTA |
| `documentos.documentos_empleado` (L1060) | 20-documents · P4 | `id` uuid | sí, sin `Ref` (L1062) | 3 | 2 | sí: hija y padre | tenant, **sin bypass de plataforma** | médicos, personales | sí / no / no | H-01 (L1062), H-04 (L1065, L1071, L1072), H-07, H-19. `archivo_id` (L1065) no tiene `Ref`: un documento podría no tener archivo. | ALTA |
| `documentos.accesos_documento` (L1080) | 20-documents · P4 | `id` uuid | sí, sin `Ref` (L1082) | 1 | 0 | sí: hija | tenant | personales | no / no / no | H-01 (L1082), H-04 (L1084), H-26, H-47, H-53 | ALTA |

## 4. Hallazgos

| Id | Severidad | Hallazgo | Tablas | Propuesta |
|---|---|---|---|---|
| H-01 | ALTA | **`tenant_id` sin `Ref` a `plataforma.tenants`.** 61 de las 95 tablas con `tenant_id` no declaran su `Ref`. Sin la FK se podrían guardar filas de un tenant inexistente. Lista en §4.1. | 61 tablas | C-1 |
| H-02 | ALTA | **FK simple entre tablas de tenant.** 163 `Ref` unen dos tablas con `tenant_id` y todos apuntan solo a `id`. PostgreSQL no aplica RLS al comprobar una FK, así que una fila del tenant A puede referenciar otra del tenant B. Afecta a 78 tablas hijas y exige `UNIQUE (tenant_id, id)` en 42 tablas padre (columna «FK compuesta»). | General: columna «FK compuesta» | C-2 |
| H-03 | MEDIA | **FK de tenant hacia `plataforma.usuarios`.** 24 `Ref` van de una tabla de tenant a `plataforma.usuarios`, que es global: no admiten FK compuesta. La BD no puede garantizar que el usuario tenga membresía en ese tenant (§4.2). | General: §4.2 | C-2 |
| H-04 | ALTA | **Columnas con forma de FK y sin `Ref`.** Seis columnas apuntan por nombre y tipo a `documentos.archivos` o `plataforma.usuarios` y no tienen `Ref` (§4.3). | `documentos.documentos_empleado`, `documentos.accesos_documento`, `rh.decisiones_revision_asistencia`, `rh.evidencias_revision_asistencia` | C-3 |
| H-05 | ALTA | **Nulabilidad sin definir.** Solo 24 de las 1198 columnas llevan `not null`, además de las 111 PK. Ni siquiera las `tenant_id`, salvo `rh.transiciones_horario_norma.tenant_id` (L1527). Prisma obliga a elegir entre `T` y `T?` en cada campo. | General: todas las tablas | C-4 |
| H-06 | ALTA | **Falta `unique` en claves de identidad, idempotencia o secreto.** El DBML solo declara un `unique`: `rh.normas_laborales.codigo` (L1493). Faltan los que evitan duplicar cuentas, cobros, tokens o asignaciones (§4.5). | 26 tablas | C-5 |
| H-07 | MEDIA | **Falta `unique` en claves naturales de catálogos, versiones e hijas.** Mismo problema que H-06 con menor impacto (§4.5). | 35 tablas | C-6 |
| H-08 | MEDIA | **Vigencias sin regla de solape ni de extremo.** 28 tablas tienen un par desde/hasta sin restricción de solape. Solo `rh.etapas_normativas_jornada.fecha_vigencia_fin` (L1509) aclara que el fin es exclusivo. | 28 tablas | C-7 |
| H-09 | ALTA | **Ciclo entre `suscripciones` y `tarifas_contratadas`.** `comercial.suscripciones.tarifa_contratada_actual_id` (L1670) y `comercial.tarifas_contratadas.suscripcion_id` (L1673) forman el único ciclo entre tablas distintas. Además, nada asegura que la tarifa actual sea de esa misma suscripción. | `comercial.suscripciones`, `comercial.tarifas_contratadas` | C-8 |
| H-10 | BLOQUEANTE | **Alcance de la suscripción sin decidir (tenant o empresa).** Lo dicen la cabecera (L4) y D-13. `comercial.suscripciones.empresa_id` (L216) y `comercial.suscripciones.alcance` (L217) admiten las dos lecturas y `suscripcion_empresas` añade una tercera, el reparto por empresa. Sin decidirlo no se pueden fijar nulabilidad, `CHECK` ni la unicidad de la suscripción vigente que pide DB-09-002. | `comercial.suscripciones`, `comercial.suscripcion_empresas`, `comercial.suscripcion_items`, `comercial.tarifas_contratadas`, `comercial.acuerdos_comerciales`, `comercial.renovacion_detalle_empresas` | DA-1 · C-9 |
| H-11 | BLOQUEANTE | **`roles` no puede guardar el `Role` del contrato.** Faltan cuatro datos: `description` y `updatedAt`, que exige solo el contrato §11.1; `active`, que exige solo `RoleRecord` (`libs/authz`), aunque §11.5 habla de roles activos; y `scope`, que exigen ambos. También falta fijar qué significa `tenant_id` nulo: en contrato y código solo es nulo en roles de plataforma, de modo que un rol de sistema de tenant sí lleva su tenant. | `plataforma.roles` | C-10 |
| H-12 | BLOQUEANTE | **No hay dónde guardar las empresas de una membresía.** `CompanyAccess` distingue `unrestricted` de `restricted` con lista de empresas (§11.5, D-11). El DBML no tiene ni la marca ni la relación membresía-empresa, y `plataforma.membresias_tenant.empleado_id` (L45) no sirve: indica quién es la persona, no qué empresas gestiona. Leer «sin filas» como «sin restricción» abriría todo el tenant. | `plataforma.membresias_tenant` | C-11 |
| H-13 | ALTA | **Roles de plataforma como texto libre.** `plataforma.administradores_plataforma.rol_plataforma` (L85) no tiene catálogo ni permisos asociados. El código espera de plataforma un `RoleRecord` y una asignación con `membershipId`, igual que en tenant. | `plataforma.administradores_plataforma` | DA-4 · C-12 |
| H-14 | MEDIA | **`permisos` frente al catálogo en código.** ADR-008 sitúa el catálogo en `libs/authz`; la tabla guarda `codigo` y `descripcion`, sin `scope`. Dos fuentes pueden divergir, y borrar un permiso retirado rompería `rol_permisos`. | `plataforma.permisos`, `plataforma.rol_permisos` | C-13 |
| H-15 | BLOQUEANTE | **La asignación de rol no guarda quién la hizo.** `RoleAssignment.assignedBy` es parte del contrato §11.1 y `membresia_roles` no tiene columna para ello. `assignedAt` sí puede salir de `creado_en`. | `plataforma.membresia_roles` | C-13 |
| H-16 | BLOQUEANTE | **Tablas de sesión y desafíos sujetas a ADR-004.** ADR-001 fija sesión propia en PostgreSQL, pero el mecanismo sigue pendiente. `plataforma.sesiones_auth.refresh_hash` (L1337) supone refresh token, mientras BE-02-004 pide sesión opaca. No hay columnas de dispositivo ni último uso, ni tabla para factores MFA y códigos de recuperación (BE-02-009). | `plataforma.sesiones_auth`, `plataforma.desafios_auth` | DA-2 · C-14 |
| H-17 | MEDIA | **Hash de códigos cortos.** `plataforma.desafios_auth.codigo_hash` (L1326): un OTP de pocos dígitos se recupera por fuerza bruta aunque se guarde como hash simple. | `plataforma.desafios_auth` | C-14 |
| H-18 | MEDIA | **`usuarios` sin marca de correo verificado.** BE-02-006 exige verificación de correo y no hay columna que la registre. | `plataforma.usuarios` | C-14 |
| H-19 | ALTA | **Datos sensibles sin bypass de plataforma.** La regla 3 de 05-rbac excluye al SuperAdmin de los expedientes médicos y de los datos sensibles de tenants. 26 tablas quedan marcadas «tenant, sin bypass de plataforma» (§4.7); la política debe crearse en la misma migración que la tabla. | 26 tablas | C-15 |
| H-20 | ALTA | **Tablas de plataforma sin `tenant_id`.** Seis tablas con datos de personas, tenants o pagos no se pueden aislar con la política común por `tenant_id`. Necesitan política propia o quedarían abiertas a cualquier consulta de la aplicación. | `plataforma.tenants`, `plataforma.usuarios`, `plataforma.administradores_plataforma`, `plataforma.desafios_auth`, `plataforma.sesiones_auth`, `comercial.stripe_webhook_events` | C-15 |
| H-21 | ALTA | **Filas legítimas sin tenant.** El contrato §11.1 y el evento de auditoría en código admiten `tenantId: null` en plataforma, y un correo a un SuperAdmin tampoco tiene tenant. Exigir `tenant_id NOT NULL` impediría registrarlas; permitirlo sin política propia las mostraría a quien no debe. No bloquea: el DBML no prohíbe el nulo, y el contrato §11.2 deja la forma definitiva del evento a 12-audit. | `plataforma.auditoria_eventos`, `comunicaciones.mensajes`, `comunicaciones.consumos_comunicacion` | C-16 |
| H-22 | MEDIA | **Catálogos de tenant que parecen globales.** Nueve catálogos con contenido legal o de sistema llevan `tenant_id`. No se dice si habrá filas globales (`tenant_id` nulo) o una copia por tenant. | 9 tablas | DA-5 · C-17 |
| H-23 | MEDIA | **Estados y tipos como texto libre.** El DBML no define ningún `Enum`. 12 columnas documentan sus valores en una nota y 99 no los documentan (§4.4). | General: §4.4 | DA-6 · C-18 |
| H-24 | MEDIA | **Sin `actualizado_en`.** Solo 3 tablas registran la última modificación y con dos nombres distintos (`rh.empleados.ultima_actualizacion_en` (L449)). BE-03-003 pide control de concurrencia y el contrato §11.1 pide `updatedAt`. Ninguna tabla tiene borrado lógico explícito. | General: columna «Fechas y baja» | C-19 |
| H-25 | ALTA | **Archivos fuera de `documentos.archivos`.** Seis columnas `*_storage_key` guardan la clave del objeto directamente y eluden el estado, el antimalware y la bitácora de accesos del esquema `documentos` (§4.6). En `examenes_salud` e `incidentes_laborales` el archivo puede ser médico. | `comercial.cfdis_suscripcion`, `rh.consentimientos_empleado`, `rh.contratos`, `rh.examenes_salud`, `rh.entregas_equipo`, `rh.incidentes_laborales` | C-20 |
| H-26 | MEDIA | **Registros inmutables sin protección.** El backlog exige que marcajes, decisiones, auditoría, libros de movimientos, tarifas contratadas y versiones publicadas no se editen; el modelo no lo impide. | `plataforma.auditoria_eventos`, `comercial.movimientos_cupo`, `comercial.tarifas_contratadas`, `rh.marcajes`, `rh.movimientos_saldo`, `rh.decisiones_revision_asistencia`, `rh.versiones_horario`, `documentos.accesos_documento` | C-21 |
| H-27 | ALTA | **Idempotencia sin columna.** DB-18-002, DB-07-002 y BE-09-008 exigen claves idempotentes en marcajes, mensajes y movimientos de cupo. Ninguna de esas tablas tiene la columna; `cambios_suscripcion` y `movimientos_saldo` sí. | `rh.marcajes`, `comunicaciones.mensajes`, `comercial.movimientos_cupo` | C-22 |
| H-28 | ALTA | **Horarios: columnas antiguas y versionadas a la vez.** `rh.horario_tramos.horario_dia_id` (L557) dice que `horario_id` «sera legado tras migracion», pero no hay datos previos que migrar. Crear ambas deja dos caminos al mismo dato: qué FK es obligatoria y qué `dia_semana` manda. | `rh.horarios`, `rh.horario_tramos`, `rh.asignaciones_jornada` | C-24 |
| H-29 | BLOQUEANTE | **Granularidad de `asistencias` sin definir.** `rh.sesiones_jornada.turno_programado_id` (L1152) «permite varios turnos por dia», pero `asistencias` solo tiene empleado y `fecha_jornada`. No se sabe si hay una fila por día o por turno, y por tanto cuál es su clave única. Horas extra y revisiones dependen de ella. BE-18-008 habla de «asistencias diarias», lo que apunta a una fila por día, pero no lo decide. | `rh.asistencias` | DA-3 · C-25 |
| H-30 | ALTA | **Tolerancia definida en dos sitios y sin prioridad.** `horarios` y `politicas_tolerancia` guardan minutos de tolerancia. BE-19-001 pide alcance por horario, centro, empresa y empleado: no hay columna de centro ni de empleado, ni regla de prioridad (DB-19-002). | `rh.horarios`, `rh.politicas_tolerancia` | DA-7 · C-26 |
| H-31 | MEDIA | **Jefatura definida en varios sitios.** `rh.asignaciones_puesto.jefe_empleado_id` (L526), `relaciones_reporte` y `rh.departamentos.responsable_empleado_id` (L400) pueden contradecirse. BE-05-009 da permisos según esa relación, así que la fuente elegida decide accesos. | `rh.asignaciones_puesto`, `rh.relaciones_reporte`, `rh.departamentos` | DA-8 · C-27 |
| H-32 | MEDIA | **Dos flujos para corregir asistencia.** `solicitudes_correccion_marcaje` y `solicitudes_revision_asistencia` cubren casos que se solapan: ambas apuntan a un marcaje, con motivo y estado propios. | `rh.solicitudes_correccion_marcaje`, `rh.solicitudes_revision_asistencia` | DA-9 · C-28 |
| H-33 | ALTA | **Registro patronal y centro se apuntan entre sí.** `rh.centros_trabajo.registro_patronal_id` (L1653) existe, y `rh.registros_patronales.centro_trabajo_id` (L930) apunta en sentido contrario sin `Ref`. Añadirlo crearía un segundo ciclo y no se sabe cuál manda. | `rh.centros_trabajo`, `rh.registros_patronales` | DA-10 · C-29 |
| H-34 | MEDIA | **Datos duplicados en la misma tabla.** `rh.empresas.representante_legal` (L338) y `rh.empresas.representante_legal_nombre` (L348); `rh.centros_trabajo.direccion_mexicana` (L366) y `rh.domicilios_empleado.direccion_mexicana` (L457) (`jsonb`) junto a la dirección en columnas; `rh.contratos.documento_storage_key` (L506) y `rh.contratos.escrito_firmado_archivo_id` (L514). | `rh.empresas`, `rh.centros_trabajo`, `rh.domicilios_empleado`, `rh.contratos` | C-30 |
| H-35 | MEDIA | **Tipo de jornada en varias representaciones.** Texto en `rh.contratos.tipo_jornada` (L512), `rh.horarios.tipo_jornada` (L540) y `rh.reglas_jornada.tipo_jornada` (L640), además del catálogo `tipos_jornada` y de `rh.versiones_horario.categoria_legal` (L1373). La etiqueta operativa y la categoría legal no son lo mismo (BE-17-001). | `rh.contratos`, `rh.horarios`, `rh.reglas_jornada` | C-24 |
| H-36 | MEDIA | **Importes sin moneda.** Nueve tablas guardan importes sin columna `moneda`. En algunas se deduce del padre; en `horas_extra`, `beneficios_empleado` y `pagos_prestacion` no hay de dónde deducirla con certeza (§4.6). | 9 tablas | C-31 |
| H-37 | BAJA | **Columnas `*_en` de tipo `date`.** `rh.pagos_prestacion.pagado_en` (L777), `rh.examenes_salud.realizado_en` (L807), `rh.entregas_equipo.entregado_en` (L819) y `rh.entregas_equipo.reposicion_en` (L820) usan el sufijo de los instantes para una fecha civil. | `rh.pagos_prestacion`, `rh.examenes_salud`, `rh.entregas_equipo` | C-32 |
| H-38 | MEDIA | **Cifrado sin versión de clave.** `rh.perfiles_salud.datos_minimos_cifrados` (L798), `rh.cuentas_bancarias_empleado.clabe_token_cifrado` (L1260) y `plataforma.perfiles_biometricos_faciales.referencia_externa_cifrada` (L1111) no guardan con qué clave se cifraron: no se puede rotar por partes. | `rh.perfiles_salud`, `rh.cuentas_bancarias_empleado`, `plataforma.perfiles_biometricos_faciales` | C-33 |
| H-39 | MEDIA | **CURP, RFC y NSS en claro.** `rh.empleados.curp` (L432), `rh.empleados.rfc` (L433), `rh.empleados.nss` (L434) y `rh.empresas.representante_legal_curp` (L350) son `text`. DB-16-002 pide protegerlos y no dice cómo; cifrarlos impide buscar y validar unicidad sin un índice ciego. | `rh.empleados`, `rh.empresas` | DA-12 · C-33 |
| H-40 | MEDIA | **Referencias polimórficas.** `rh.marcajes.referencia_id` (L588) (con `referencia_tipo`) y `plataforma.auditoria_eventos.registro_id` (L108) no pueden tener FK. En auditoría es lo esperado; en marcajes nada impide apuntar a un registro inexistente o de otro tenant. | `rh.marcajes` | C-34 |
| H-41 | MEDIA | **Coherencia de empresa sin garantía.** 28 tablas con `empleado_id` no tienen `empresa_id`: el filtro por empresa exige un `JOIN`. 7 tienen ambas columnas y nada asegura que coincidan con la empresa del empleado, que puede cambiar. | General: §4.9 | DA-13 · C-36 |
| H-42 | MEDIA | **Unicidad de personas y empresas.** No se dice si CURP, RFC o número de empleado son únicos por empresa o por tenant, qué pasa en un reingreso, ni si dos tenants pueden registrar el mismo RFC. | `rh.empleados`, `rh.empresas` | DA-11 · C-35 |
| H-43 | ALTA | **No hay tabla outbox.** BE-01-011 exige outbox transaccional y ninguna de las 111 tablas lo es. No bloquea las demás migraciones, pero sí esa tarea. | General: tabla que falta | C-23 |
| H-44 | MEDIA | **Funciones del backlog sin tabla.** Importaciones (DB-14-001) y solicitudes de privacidad (DB-28-001) ya piden ADR. Tampoco hay dónde guardar la lectura de notificaciones internas (BE-07-010) ni las credenciales de WhatsApp por empresa (BE-24-001). | `comunicaciones.whatsapp_cuentas_empresa` | C-42 |
| H-45 | MEDIA | **Ausencias e incidentes sin vínculo documental.** `rh.tipos_ausencia.requiere_documento` (L671) existe, pero `solicitudes_tiempo` no puede enlazar el documento ni la fecha de decisión. `incidentes_laborales` no puede enlazar la incapacidad que pide BE-22-002. | `rh.solicitudes_tiempo`, `rh.incidentes_laborales` | DA-14 · C-37 |
| H-46 | BAJA | **PK de dos tipos y sin generador.** 69 PK son `uuid` y 42 `bigint`, todas sin valor por defecto. `bigint` se lee como `BigInt` en Prisma, que `JSON.stringify` no admite, y revela volumen si se expone. | General: todas las tablas | C-32 |
| H-47 | BAJA | **Tablas sin `creado_en`.** `documentos.accesos_documento` y `rh.etapas_normativas_jornada`. Tienen `documentos.accesos_documento.ocurrido_en` (L1088) y `rh.etapas_normativas_jornada.publicado_en` (L1521). | `documentos.accesos_documento`, `rh.etapas_normativas_jornada` | C-19 |
| H-48 | ALTA | **FK hacia tablas de una fase posterior.** 14 `Ref` salen de una tabla cuyo módulo es de una fase anterior al de la tabla destino. No son ciclos, pero impiden migrar módulo a módulo con todas las FK puestas (`ORDEN_ESQUEMAS.md` §4). | 14 tablas | C-40 |
| H-49 | MEDIA | **Límites legales por validar.** `etapas_normativas_jornada` se anuncia con cinco filas precargadas (L1503) que no están en el DBML. DB-17-003 exige comprobarlas contra la fuente oficial. | `rh.normas_laborales`, `rh.etapas_normativas_jornada` | DA-17 · C-41 |
| H-50 | BLOQUEANTE | **La invitación no lleva alcance de empresa.** Con D-11, invitar a alguien restringido a unas empresas exige guardar esa restricción. Si se omite, la membresía nacería sin restricción. | `plataforma.invitaciones` | C-11 |
| H-51 | MEDIA | **Acceso de soporte sin límites explícitos.** `accesos_soporte` no guarda revocación anticipada, y `plataforma.accesos_soporte.nivel_acceso` (L96) no define valores ni excluye lo médico (BE-12-005). | `plataforma.accesos_soporte` | DA-15 · C-38 |
| H-52 | MEDIA | **Solape de salario general y por puesto.** BE-16-007 permite sueldo general y por puesto «sin duplicación». `rh.salarios.asignacion_puesto_id` (L732) es opcional y no se define si ambos pueden coexistir. | `rh.salarios` | DA-16 · C-39 |
| H-53 | BAJA | **Datos personales técnicos sin retención.** IP y cargas de webhook: `plataforma.sesiones_auth.ip_origen` (L1339), `documentos.accesos_documento.ip_origen` (L1087), `comercial.stripe_webhook_events.payload` (L280). Falta el plazo de conservación. | `plataforma.sesiones_auth`, `documentos.accesos_documento`, `comercial.stripe_webhook_events` | C-42 |
| H-54 | BLOQUEANTE | **Modelo comercial de comunicaciones sin decidir (D-13).** D-13 deja abierto qué se cobra, a quién y con qué cuota: tarifas con vigencias, paquetes, compras y consumo por tenant o por empresa. `comunicaciones.consumos_comunicacion.tenant_id` (L984) y `comunicaciones.compras_paquete_comunicacion.tenant_id` (L1019) solo identifican al tenant: ninguna de las dos tablas tiene `empresa_id`, y BE-24-007 y FE-24-004 piden costos y cuota por empresa. Tampoco hay dónde guardar la cuota. Es el mismo problema que H-10 y conviene decidirlos juntos. | `comunicaciones.tarifas_comunicacion`, `comunicaciones.paquetes_comunicacion`, `comunicaciones.consumos_comunicacion`, `comunicaciones.compras_paquete_comunicacion` | DA-18 · C-43 |
| H-55 | BLOQUEANTE | **`mensajes` no puede guardar el `NotificationMessage` del contrato.** El contrato §12.1 exige `attempts` y `eventType`, y la tabla no tiene ninguno. Los intentos de BullMQ viven en Redis y no sirven como historial. Tampoco está claro si `comunicaciones.mensajes.recibido_en` (L978) equivale a `deliveredAt` o es para mensajes entrantes. | `comunicaciones.mensajes` | C-44 |

### 4.1 `tenant_id`

- **Sin `Ref` a `plataforma.tenants` (61):** `plataforma.rol_permisos` (L68), `plataforma.membresia_roles` (L76), `comercial.precios_acuerdo` (L188), `comercial.suscripcion_items` (L222), `comercial.cambios_suscripcion` (L239), `comercial.movimientos_cupo` (L254), `comercial.facturas_suscripcion` (L286), `comercial.pagos_suscripcion` (L301), `comercial.cfdis_suscripcion` (L312), `rh.centros_trabajo` (L363), `rh.departamentos` (L391), `rh.puestos` (L408), `rh.domicilios_empleado` (L455), `rh.contactos_emergencia` (L478), `rh.consentimientos_empleado` (L489), `rh.contratos` (L501), `rh.asignaciones_puesto` (L520), `rh.horarios` (L537), `rh.horario_tramos` (L549), `rh.asignaciones_jornada` (L562), `rh.marcajes` (L577), `rh.asistencias` (L602), `rh.horas_extra` (L622), `rh.dias_festivos` (L655), `rh.solicitudes_tiempo` (L677), `rh.movimientos_saldo` (L703), `rh.salarios` (L716), `rh.beneficios_empleado` (L746), `rh.pagos_prestacion` (L771), `rh.afiliaciones` (L784), `rh.perfiles_salud` (L796), `rh.examenes_salud` (L805), `rh.entregas_equipo` (L815), `rh.incidentes_laborales` (L827), `rh.capacitaciones` (L849), `rh.participaciones_capacitacion` (L860), `rh.turnos_programados` (L870), `rh.solicitudes_correccion_marcaje` (L886), `rh.aprobaciones_horas_extra` (L899), `rh.calendarios_laborales` (L911), `rh.registros_patronales` (L922), `documentos.tipos_documento` (L1030), `documentos.archivos` (L1042), `documentos.documentos_empleado` (L1062), `documentos.accesos_documento` (L1082), `plataforma.enrolamientos_faciales` (L1093), `plataforma.perfiles_biometricos_faciales` (L1107), `plataforma.verificaciones_faciales` (L1121), `rh.politicas_marcaje` (L1133), `rh.sesiones_jornada` (L1145), `comunicaciones.whatsapp_cuentas_empresa` (L1157), `rh.politicas_tolerancia` (L1169), `rh.solicitudes_revision_asistencia` (L1184), `rh.decisiones_revision_asistencia` (L1200), `rh.evidencias_revision_asistencia` (L1212), `rh.domicilios_fiscales_empresa` (L1222), `rh.datos_fiscales_empleado` (L1241), `rh.cuentas_bancarias_empleado` (L1256), `comercial.tarifas_contratadas` (L1270), `comercial.renovaciones_suscripcion` (L1292), `plataforma.invitaciones` (L1309).
- **Tablas sin `tenant_id` (16):** las 10 de catálogo global son correctas (`plataforma.permisos`, `plataforma.modulos`, `comercial.planes`, `comercial.precios_plan`, `comercial.escalas_empleados`, `comercial.modulos_plan`, `comunicaciones.canales_comunicacion`, `comunicaciones.paquetes_comunicacion`, `rh.normas_laborales`, `rh.etapas_normativas_jornada`). Las otras 6 son de plataforma y necesitan política propia (H-20): `plataforma.tenants`, `plataforma.usuarios`, `plataforma.administradores_plataforma`, `plataforma.desafios_auth`, `plataforma.sesiones_auth`, `comercial.stripe_webhook_events`.
- **Catálogos de tenant que parecen globales (H-22):** `rh.reglas_jornada`, `rh.dias_festivos`, `rh.tipos_ausencia`, `rh.tabla_vacaciones`, `rh.catalogo_prestaciones`, `rh.tipos_jornada`, `comunicaciones.plantillas_mensaje`, `comunicaciones.tarifas_comunicacion`, `documentos.tipos_documento`.
- Ninguna tabla claramente de tenant carece de `tenant_id`.

### 4.2 Reparto de los 250 `Ref`

| Tipo de `Ref` | Cantidad | Tratamiento |
|---|---|---|
| Tenant → tenant | 163 | FK compuesta |
| Hacia `plataforma.tenants` | 36 | FK simple; es la raíz |
| Tenant → `plataforma.usuarios` | 24 | FK simple; el caso de uso comprueba la membresía |
| Tenant → otra tabla global | 17 | FK simple; no puede ser compuesta |
| Global → global | 10 | FK simple |
| Global → tenant | 0 | No hay |
| **Total** | **250** |  |

De ellos, 70 cruzan de un esquema a otro, lo que PostgreSQL permite. `Ref` rotos: 0. Duplicados: 0. Ciclos entre tablas: 1 (H-09). Autorreferencias: `rh.departamentos.departamento_padre_id` (L1579), `rh.puestos.puesto_padre_id` (L1582), `rh.marcajes.corrige_marcaje_id` (L1599), `documentos.documentos_empleado.reemplaza_documento_id` (L1734); la FK no evita bucles en esas jerarquías.

### 4.3 Columnas con forma de FK y sin `Ref`

| Columna | Destino esperado |
|---|---|
| `documentos.documentos_empleado.archivo_id` (L1065) | `documentos.archivos` |
| `documentos.documentos_empleado.cargado_por_usuario_id` (L1071) | `plataforma.usuarios` |
| `documentos.documentos_empleado.verificado_por_usuario_id` (L1072) | `plataforma.usuarios` |
| `documentos.accesos_documento.actor_usuario_id` (L1084) | `plataforma.usuarios` |
| `rh.decisiones_revision_asistencia.evaluador_usuario_id` (L1202) | `plataforma.usuarios` |
| `rh.evidencias_revision_asistencia.agregado_por_usuario_id` (L1216) | `plataforma.usuarios` |
| `rh.registros_patronales.centro_trabajo_id` (L930) | `rh.centros_trabajo`; caso aparte, ver H-33 |

### 4.4 Estados y tipos sin `Enum`

Valores documentados en una nota (12):

| Columna | Valores |
|---|---|
| `comercial.suscripciones.alcance` (L217) | tenant, empresa |
| `rh.marcajes.tipo` (L580) | inicio_jornada, inicio_comida, fin_comida, fin_jornada |
| `rh.reglas_jornada.estado_revision` (L650) | borrador, aprobada, archivada |
| `rh.versiones_horario.estado` (L1369) | borrador, publicada, retirada |
| `rh.versiones_horario.categoria_legal` (L1373) | diurna, nocturna, mixta |
| `rh.versiones_horario.validacion_normativa_estado` (L1375) | pendiente, conforme, no_conforme |
| `rh.pausas_horario.tipo` (L1394) | comida, descanso, otra |
| `rh.relaciones_reporte.tipo_relacion` (L1423) | directa, funcional, matricial |
| `rh.conceptos_compensacion.tipo` (L1437) | bonificacion, descuento |
| `rh.movimientos_compensacion.estado` (L1457) | solicitado, aprobado, rechazado, aplicado, cancelado |
| `rh.normas_laborales.estado` (L1499) | vigente, sustituida |
| `rh.transiciones_horario_norma.estado` (L1537) | propuesta, validada, aprobada, aplicada, requiere_revision, cancelada |

Sin valores documentados (99), por orden del DBML:

`plataforma.tenants.estado_operativo` (L13), `plataforma.tenants.estado_facturacion` (L14), `plataforma.usuarios.proveedor_identidad` (L34), `plataforma.usuarios.estado` (L35), `plataforma.membresias_tenant.estado` (L44), `plataforma.administradores_plataforma.rol_plataforma` (L85), `plataforma.accesos_soporte.nivel_acceso` (L96), `plataforma.auditoria_eventos.accion` (L109), `plataforma.modulos.estado` (L119), `plataforma.tenant_modulos.origen` (L129), `comercial.acuerdos_comerciales.estado` (L175), `comercial.acuerdos_comerciales.renovacion_politica` (L176), `comercial.suscripciones.estado` (L205), `comercial.suscripciones.stripe_estado` (L212), `comercial.suscripcion_items.tipo` (L224), `comercial.cambios_suscripcion.accion` (L241), `comercial.cambios_suscripcion.estado` (L247), `comercial.movimientos_cupo.tipo` (L257), `comercial.movimientos_cupo.origen_evento` (L260), `comercial.stripe_webhook_events.estado` (L278), `comercial.facturas_suscripcion.estado` (L293), `comercial.pagos_suscripcion.estado` (L305), `comercial.cfdis_suscripcion.estado` (L316), `rh.empresas.tipo_persona` (L342), `rh.empresas.estatus_fiscal` (L343), `rh.puestos.nivel` (L416), `rh.empleados.estado_laboral` (L437), `rh.empleados.sexo_registro` (L444), `rh.consentimientos_empleado.tipo` (L491), `rh.contratos.tipo_contrato` (L503), `rh.contratos.estado` (L507), `rh.contratos.modalidad_contratacion` (L511), `rh.contratos.tipo_jornada` (L512), `rh.horarios.tipo_jornada` (L540), `rh.asignaciones_jornada.modalidad` (L567), `rh.marcajes.canal` (L583), `rh.marcajes.referencia_tipo` (L587), `rh.marcajes.validacion` (L593), `rh.asistencias.estado` (L609), `rh.asistencias.clasificacion_calculada` (L612), `rh.asistencias.clasificacion_revisada` (L613), `rh.asistencias.revision_estado` (L617), `rh.horas_extra.estado` (L630), `rh.reglas_jornada.tipo_jornada` (L640), `rh.dias_festivos.tipo` (L659), `rh.tipos_ausencia.categoria` (L668), `rh.tipos_ausencia.paga_quien` (L669), `rh.solicitudes_tiempo.estado` (L682), `rh.movimientos_saldo.tipo` (L705), `rh.movimientos_saldo.origen` (L709), `rh.salarios.periodicidad` (L720), `rh.salarios.tipo_salario` (L726), `rh.salarios.forma_pago` (L729), `rh.salarios.motivo_codigo` (L731), `rh.catalogo_beneficios.tipo` (L740), `rh.catalogo_prestaciones.unidad` (L760), `rh.afiliaciones.institucion` (L787), `rh.examenes_salud.resultado_aptitud` (L808), `rh.incidentes_laborales.tipo` (L830), `rh.incidentes_laborales.gravedad` (L833), `rh.participaciones_capacitacion.resultado` (L864), `rh.turnos_programados.estado` (L878), `rh.solicitudes_correccion_marcaje.estado` (L891), `rh.aprobaciones_horas_extra.estado` (L902), `rh.registros_patronales.clase_riesgo` (L925), `comunicaciones.plantillas_mensaje.estado` (L951), `comunicaciones.preferencias_notificacion.tipo_evento` (L961), `comunicaciones.mensajes.sentido` (L972), `comunicaciones.mensajes.proveedor` (L974), `comunicaciones.mensajes.estado` (L976), `comunicaciones.tarifas_comunicacion.tipo_mensaje` (L998), `documentos.archivos.proveedor` (L1043), `documentos.archivos.estado` (L1051), `documentos.archivos.origen_carga` (L1055), `documentos.archivos.resultado_antimalware` (L1057), `documentos.documentos_empleado.estado` (L1069), `documentos.documentos_empleado.estado_revision` (L1076), `documentos.documentos_empleado.creado_desde` (L1077), `documentos.accesos_documento.accion` (L1085), `plataforma.enrolamientos_faciales.estado` (L1097), `plataforma.enrolamientos_faciales.proveedor` (L1098), `plataforma.perfiles_biometricos_faciales.proveedor` (L1110), `plataforma.perfiles_biometricos_faciales.estado` (L1113), `plataforma.verificaciones_faciales.tipo` (L1125), `plataforma.verificaciones_faciales.resultado` (L1126), `rh.sesiones_jornada.estado` (L1150), `comunicaciones.whatsapp_cuentas_empresa.provider` (L1159), `comunicaciones.whatsapp_cuentas_empresa.estado` (L1163), `rh.solicitudes_revision_asistencia.tipo` (L1190), `rh.solicitudes_revision_asistencia.estado` (L1192), `rh.decisiones_revision_asistencia.accion` (L1203), `rh.decisiones_revision_asistencia.clasificacion_aprobada` (L1204), `rh.evidencias_revision_asistencia.tipo` (L1215), `comercial.tarifas_contratadas.renovacion_politica` (L1282), `comercial.renovaciones_suscripcion.estado` (L1302), `plataforma.invitaciones.estado` (L1314), `plataforma.desafios_auth.tipo` (L1324), `plataforma.sesiones_auth.metodo_login` (L1338), `comercial.suscripcion_empresas.estado` (L1469).

Se excluyen los códigos de catálogo propios, los catálogos oficiales (régimen fiscal, uso de CFDI, banco), los textos descriptivos (`empresas.sector`, `contactos_emergencia.parentesco`), el tipo de evento de Stripe (lo define Stripe) y `estado` en `rh.centros_trabajo`, `rh.domicilios_empleado` y `rh.domicilios_fiscales_empresa`, que es la entidad federativa.

### 4.5 `unique` que faltan

«Crítica» corresponde a H-06 y «natural» a H-07. Son claves candidatas: las revisa cada módulo.

| Tabla | Tipo | Clave única propuesta |
|---|---|---|
| `plataforma.tenants` | crítica | `slug` |
| `plataforma.configuraciones_tenant` | crítica | `(tenant_id)` |
| `plataforma.usuarios` | crítica | `lower(email)` |
| `plataforma.membresias_tenant` | crítica | `(tenant_id, usuario_id)`; `(tenant_id, empleado_id)` si no es nulo |
| `plataforma.roles` | crítica | `(tenant_id, lower(nombre))`; `(tenant_id, codigo)` si no es nulo |
| `plataforma.permisos` | crítica | `codigo` |
| `plataforma.rol_permisos` | crítica | `(tenant_id, rol_id, permiso_id)` |
| `plataforma.membresia_roles` | crítica | `(tenant_id, membresia_id, rol_id)` |
| `plataforma.administradores_plataforma` | crítica | `(usuario_id, rol_plataforma)` |
| `plataforma.modulos` | natural | `codigo` |
| `comercial.planes` | natural | `codigo` |
| `comercial.precios_plan` | natural | `(plan_id, periodo_meses, moneda, version)` |
| `comercial.escalas_empleados` | natural | `(precio_plan_id, empleados_desde)` |
| `comercial.acuerdos_comerciales` | natural | `(tenant_id, codigo)` |
| `comercial.precios_acuerdo` | natural | `(tenant_id, acuerdo_id, periodo_meses, moneda, version)` |
| `comercial.suscripciones` | crítica | `stripe_subscription_id` |
| `comercial.suscripcion_items` | crítica | `stripe_item_id` |
| `comercial.cambios_suscripcion` | crítica | `(tenant_id, idempotency_key)` |
| `comercial.stripe_clientes` | crítica | `(tenant_id)`; `stripe_customer_id` |
| `comercial.stripe_webhook_events` | crítica | `stripe_event_id` |
| `comercial.facturas_suscripcion` | crítica | `stripe_invoice_id` |
| `comercial.pagos_suscripcion` | crítica | `stripe_payment_intent_id` |
| `comercial.cfdis_suscripcion` | crítica | `uuid_sat` |
| `comercial.modulos_plan` | natural | `(plan_id, modulo_id)` |
| `rh.centros_trabajo` | natural | `(tenant_id, empresa_id, codigo)` |
| `rh.departamentos` | natural | `(tenant_id, empresa_id, codigo)` |
| `rh.puestos` | natural | `(tenant_id, empresa_id, codigo)` |
| `rh.contratos` | natural | `(tenant_id, empresa_id, numero_contrato)` |
| `rh.dias_festivos` | natural | `(tenant_id, calendario_id, fecha)` |
| `rh.tipos_ausencia` | natural | `(tenant_id, codigo)` |
| `rh.tabla_vacaciones` | natural | `(tenant_id, politica_codigo, antiguedad_desde, vigente_desde)` |
| `rh.movimientos_saldo` | crítica | `(tenant_id, idempotency_key)` |
| `rh.catalogo_beneficios` | natural | `(tenant_id, codigo)` |
| `rh.catalogo_prestaciones` | natural | `(tenant_id, codigo, vigente_desde)` |
| `rh.perfiles_salud` | natural | `(tenant_id, empleado_id)` |
| `rh.cursos` | natural | `(tenant_id, codigo)` |
| `rh.participaciones_capacitacion` | natural | `(tenant_id, capacitacion_id, empleado_id)` |
| `rh.turnos_programados` | natural | `(tenant_id, asignacion_jornada_id, fecha_jornada, secuencia)` |
| `rh.registros_patronales` | natural | `(tenant_id, registro_patronal, vigente_desde)` |
| `comunicaciones.canales_comunicacion` | natural | `codigo` |
| `comunicaciones.plantillas_mensaje` | natural | `(tenant_id, canal_id, codigo, version)` |
| `comunicaciones.preferencias_notificacion` | natural | `(tenant_id, usuario_id, canal_id, tipo_evento)` y la equivalente con `empleado_id` |
| `comunicaciones.mensajes` | crítica | `(proveedor, id_externo)` |
| `comunicaciones.consumos_comunicacion` | crítica | `mensaje_id` |
| `comunicaciones.paquetes_comunicacion` | natural | `codigo` |
| `documentos.tipos_documento` | natural | `(tenant_id, codigo)` |
| `documentos.archivos` | natural | `(bucket, object_key)` |
| `documentos.documentos_empleado` | natural | `(tenant_id, reemplaza_documento_id)` si no es nulo |
| `plataforma.enrolamientos_faciales` | crítica | `token_hash` |
| `plataforma.perfiles_biometricos_faciales` | natural | `(tenant_id, empleado_id, proveedor, version)` |
| `comunicaciones.whatsapp_cuentas_empresa` | crítica | `(provider, phone_number_id)` |
| `comercial.tarifas_contratadas` | natural | `(tenant_id, suscripcion_id, version)` |
| `comercial.renovaciones_suscripcion` | crítica | `(tenant_id, suscripcion_id, periodo_inicio_en)` |
| `plataforma.invitaciones` | crítica | `token_hash`; una pendiente por `(tenant_id, lower(email_destino))` |
| `plataforma.sesiones_auth` | crítica | `refresh_hash` |
| `rh.tipos_jornada` | natural | `(tenant_id, codigo)` |
| `rh.versiones_horario` | natural | `(tenant_id, horario_id, numero_version)` |
| `rh.horario_dias` | natural | `(tenant_id, version_horario_id, dia_semana)` |
| `rh.conceptos_compensacion` | natural | `(tenant_id, empresa_id, codigo)` |
| `comercial.renovacion_detalle_empresas` | crítica | `(tenant_id, renovacion_id, empresa_id)` |
| `rh.etapas_normativas_jornada` | natural | `(norma_id, fecha_vigencia_inicio)` |

### 4.6 Dinero, fechas y archivos

- **Dinero:** `bigint` en centavos en `comercial` y `comunicaciones`; `numeric` en `rh`. Ambos son exactos.
- **Importes sin `moneda` (9):** `comercial.escalas_empleados` (L164); `comercial.suscripcion_items` (L227); `comercial.cambios_suscripcion` (L244); `comercial.pagos_suscripcion` (L304); `rh.horas_extra` (L628, L629); `rh.beneficios_empleado` (L749); `rh.pagos_prestacion` (L776); `comercial.renovaciones_suscripcion` (L1298, L1299, L1300); `comercial.renovacion_detalle_empresas` (L1482, L1483, L1484).
- **Fechas:** 191 columnas `timestamptz`, 71 `date` y 6 `time`, acordes con `docs/datetime-policy.md`. Ninguna `timestamp` sin zona.
- **Claves de archivo fuera de `documentos.archivos` (6):** `comercial.cfdis_suscripcion.xml_storage_key` (L315), `rh.consentimientos_empleado.evidencia_storage_key` (L495), `rh.contratos.documento_storage_key` (L506), `rh.examenes_salud.documento_storage_key` (L809), `rh.entregas_equipo.evidencia_storage_key` (L821), `rh.incidentes_laborales.evidencia_storage_key` (L834).

### 4.7 Datos sensibles y secretos

- **Hash o cifrado en el nombre de la columna:** `plataforma.usuarios.password_hash` (L33), `rh.perfiles_salud.datos_minimos_cifrados` (L798), `plataforma.enrolamientos_faciales.token_hash` (L1096), `plataforma.perfiles_biometricos_faciales.referencia_externa_cifrada` (L1111), `rh.cuentas_bancarias_empleado.clabe_token_cifrado` (L1260), `plataforma.invitaciones.token_hash` (L1313), `plataforma.desafios_auth.codigo_hash` (L1326), `plataforma.sesiones_auth.refresh_hash` (L1337). El algoritmo lo debe garantizar el código.
- **Médicas o que pueden contener datos médicos, sin bypass de plataforma:** `rh.perfiles_salud`, `rh.examenes_salud`, `rh.incidentes_laborales`, `rh.solicitudes_tiempo`, `rh.solicitudes_revision_asistencia`, `rh.decisiones_revision_asistencia`, `rh.solicitudes_correccion_marcaje`, `documentos.archivos`, `documentos.documentos_empleado`.
- **Biométricas, financieras personales y de expediente, sin bypass de plataforma:** `plataforma.enrolamientos_faciales`, `plataforma.perfiles_biometricos_faciales`, `plataforma.verificaciones_faciales`, `rh.salarios`, `rh.cuentas_bancarias_empleado`, `rh.datos_fiscales_empleado`, `rh.pagos_prestacion`, `rh.beneficios_empleado`, `rh.movimientos_compensacion`, `rh.horas_extra`, `rh.empleados`, `rh.domicilios_empleado`, `rh.contactos_emergencia`, `rh.consentimientos_empleado`, `rh.contratos`, `rh.afiliaciones`, `rh.marcajes`.
- El alta de empresas por SuperAdmin (13-companies) solo necesita `rh.empresas`, y las métricas pueden salir de agregados. Ninguna justifica abrir las tablas anteriores.

### 4.8 Tablas con vigencia (28)

`plataforma.tenant_modulos` (L130), `comercial.precios_plan` (L154), `comercial.acuerdos_comerciales` (L173), `comercial.suscripcion_items` (L233), `rh.departamentos` (L402), `rh.puestos` (L419), `rh.domicilios_empleado` (L462), `rh.contratos` (L504), `rh.asignaciones_puesto` (L523), `rh.asignaciones_jornada` (L568), `rh.reglas_jornada` (L641), `rh.tabla_vacaciones` (L695), `rh.salarios` (L721), `rh.beneficios_empleado` (L750), `rh.catalogo_prestaciones` (L764), `rh.registros_patronales` (L927), `comunicaciones.tarifas_comunicacion` (L1001), `rh.politicas_marcaje` (L1138), `rh.politicas_tolerancia` (L1176), `rh.domicilios_fiscales_empresa` (L1234), `rh.datos_fiscales_empleado` (L1249), `rh.cuentas_bancarias_empleado` (L1263), `comercial.tarifas_contratadas` (L1285), `rh.versiones_horario` (L1367), `rh.puesto_horarios` (L1410), `rh.relaciones_reporte` (L1425), `comercial.suscripcion_empresas` (L1470), `rh.etapas_normativas_jornada` (L1508).

### 4.9 Empresa y empleado

- **`empleado_id` sin `empresa_id` (28):** `plataforma.membresias_tenant`, `comercial.movimientos_cupo`, `rh.domicilios_empleado`, `rh.contactos_emergencia`, `rh.consentimientos_empleado`, `rh.asignaciones_jornada`, `rh.marcajes`, `rh.asistencias`, `rh.solicitudes_tiempo`, `rh.movimientos_saldo`, `rh.beneficios_empleado`, `rh.pagos_prestacion`, `rh.afiliaciones`, `rh.perfiles_salud`, `rh.examenes_salud`, `rh.entregas_equipo`, `rh.participaciones_capacitacion`, `rh.turnos_programados`, `rh.solicitudes_correccion_marcaje`, `comunicaciones.preferencias_notificacion`, `comunicaciones.mensajes`, `documentos.documentos_empleado`, `plataforma.enrolamientos_faciales`, `plataforma.perfiles_biometricos_faciales`, `plataforma.verificaciones_faciales`, `rh.sesiones_jornada`, `rh.datos_fiscales_empleado`, `rh.cuentas_bancarias_empleado`.
- **Con ambas columnas (7):** `rh.contratos`, `rh.asignaciones_puesto`, `rh.salarios`, `rh.incidentes_laborales`, `rh.solicitudes_revision_asistencia`, `rh.movimientos_compensacion`, `rh.transiciones_horario_norma`.

### 4.10 RBAC: DBML frente a `libs/authz` y contrato §11

| Concepto del código o contrato | En el DBML | Estado |
|---|---|---|
| `Role.name`, `createdAt` | `roles.nombre`, `creado_en` | Coincide |
| `Role.type` (`system`/`custom`) | `roles.es_sistema` | Se deriva |
| `Role.description`, `updatedAt`, `active` | — | Falta (H-11) |
| `Role.scope`, `tenantId` | `roles.tenant_id`, sin `scope` | Por fijar (H-11) |
| `permissionKeys` | `rol_permisos` → `permisos.codigo` | Coincide |
| `Permission.resource`, `action` | Se obtienen de `permisos.codigo` | Se deriva |
| `Permission.scope` | — | Solo en código (H-14) |
| `RoleAssignment.membershipId`, `roleId`, `assignedAt` | `membresia_roles` | Coincide |
| `RoleAssignment.assignedBy` | — | Falta (H-15) |
| `CompanyAccess` (`unrestricted`/`restricted`), D-11 | — | Falta (H-12) |
| Rol y membresía de plataforma | `administradores_plataforma.rol_plataforma` | Texto libre (H-13) |
| `RBAC_LAST_ADMIN` | `roles.codigo` + `membresias_tenant.estado` | Posible; exige bloqueo en la transacción |
| `RBAC_ROLE_IN_USE` | `membresia_roles.rol_id` | Posible con `ON DELETE RESTRICT` |
| Jefatura (BE-05-009) | `relaciones_reporte` | Fuente por confirmar (H-31) |

**Conclusión:** el modelo actual no admite la restricción por empresa de D-11. Mientras no exista, un adaptador real no debe devolver `unrestricted` por falta de datos.

## 5. Resumen y comprobación

| Esquema | Tablas | BLOQUEANTE | ALTA | MEDIA | BAJA | — |
|---|---|---|---|---|---|---|
| plataforma | 19 | 6 | 10 | 3 | 0 | 0 |
| comercial | 19 | 6 | 9 | 4 | 0 | 0 |
| rh | 60 | 1 | 43 | 14 | 0 | 2 |
| comunicaciones | 9 | 5 | 2 | 2 | 0 | 0 |
| documentos | 4 | 0 | 4 | 0 | 0 | 0 |
| **Total** | **111** | **18** | **68** | **23** | **0** | **2** |

| Módulo | Fase | Tablas |
|---|---|---|
| 02-auth | P1 | 2 |
| 03-tenants | P1 | 2 |
| 04-users | P1 | 2 |
| 05-rbac | P1 | 5 |
| 06-invitations | P1 | 1 |
| 07-notifications | P1 | 8 |
| 08-plans-pricing | P2 | 8 |
| 09-subscriptions | P2 | 8 |
| 10-billing-stripe | P2 | 5 |
| 12-audit | P1 | 2 |
| 13-companies | P3 | 4 |
| 15-organization | P4 | 5 |
| 16-employees | P4 | 9 |
| 17-schedules | P5 | 14 |
| 18-attendance | P5 | 6 |
| 19-reviews | P5 | 5 |
| 20-documents | P4 | 4 |
| 21-hr-benefits | P6 | 10 |
| 22-safety-training | P6 | 7 |
| 23-facial | P7 | 3 |
| 24-whatsapp | P8 | 1 |
| **Total** |  | **111** |

RLS: 6 plataforma; 69 tenant; 10 ninguna; 26 tenant, sin bypass de plataforma.

### Verificador

Compara estos documentos con las fuentes: tablas, módulo, fase, PK, `tenant_id`, FK, FK compuesta, severidades y orden de creación. No se guarda como `.mjs` porque `eslint .` analiza todo el repo y su configuración con tipos no admite archivos fuera de `tsconfig.json`. Desde la raíz del backend, en Git Bash:

```bash
CHECADOR=<ruta al repo checador>
sed -n '/^```js$/,/^```$/p' docs/db/AUDITORIA_DBML_v3.5.md | sed '1d;$d' |
  node --input-type=module - "$CHECADOR"
# Solo el recuento de filas:
grep -cE '^\| `(plataforma|comercial|rh|comunicaciones|documentos)\.[a-z_0-9]+` \(L[0-9]+\) \|.*P[0-9]+ \|' docs/db/AUDITORIA_DBML_v3.5.md
```

```js
import fs from 'node:fs';
const src = process.argv[2];
const read = (path) => fs.readFileSync(path, 'utf8').split(/\r?\n/);
const errors = [];
const check = (ok, message) => ok || errors.push(message);
const count = (list) =>
  JSON.stringify(list.reduce((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {}));

// Fuentes: DBML y trazabilidad.
const tables = new Map();
const refs = [];
let current;
read(`${src}/db/mini-hr-v3.5.dbml`).forEach((line, i) => {
  const table = line.match(/^Table (\S+) \{/);
  const column = line.match(/^ {2}(\w+) (\S+)/);
  const ref = line.match(/^Ref: (\w+\.\w+)\.(\w+) > (\w+\.\w+)\.\w+/);
  if (table) tables.set(table[1], (current = { line: i + 1, columns: new Map() }));
  else if (column) current.columns.set(column[1], column[2]);
  else if (ref) refs.push({ from: ref[1], column: ref[2], to: ref[3] });
});
const owners = new Map();
for (const line of read(`${src}/TRACEABILIDAD_111_TABLAS.md`)) {
  const m = line.match(/^\| \d+ \| `(\S+)` \| `(\S+)` \| (P\d+) \|/);
  if (m) owners.set(m[1], `${m[2]} · ${m[3]}`);
}
const tenant = (t) => tables.get(t).columns.has('tenant_id');
const composite = refs.filter(
  (r) => r.to !== 'plataforma.tenants' && tenant(r.from) && tenant(r.to),
);

// Matriz de la auditoría.
const audit = read('docs/db/AUDITORIA_DBML_v3.5.md');
const cells = (line) => line.split(' | ').map((c) => c.replace(/^\| | \|$/g, ''));
const levels = ['BLOQUEANTE', 'ALTA', 'MEDIA', 'BAJA', '—'];
const findings = new Map(
  audit.filter((l) => /^\| H-\d+ \| [A-Z]+ \|/.test(l)).map((l) => cells(l).slice(0, 2)),
);
const rows = audit.map(cells).filter((c) => c.length === 12 && /^`\w+\.\w+` \(L/.test(c[0]));
const seen = new Set();
for (const row of rows) {
  const [, name, line] = row[0].match(/^`(\S+)` \(L(\d+)\)$/);
  const table = tables.get(name);
  check(table && !seen.has(name), `${name}: desconocida o repetida`);
  seen.add(name);
  if (!table) continue;
  check(table.line === Number(line), `${name}: línea`);
  check(owners.get(name) === row[1], `${name}: módulo o fase`);
  check(row[2] === `\`id\` ${table.columns.get('id')}`, `${name}: PK`);
  check(row[3].startsWith('sí') === tenant(name), `${name}: tenant_id`);
  const linked = refs.some((r) => r.from === name && r.column === 'tenant_id');
  check(row[3].includes('sin `Ref`') === (tenant(name) && !linked), `${name}: Ref de tenant_id`);
  check(Number(row[4]) === refs.filter((r) => r.from === name).length, `${name}: FK salientes`);
  check(Number(row[5]) === refs.filter((r) => r.to === name).length, `${name}: FK entrantes`);
  check(row[6].includes('hija') === composite.some((r) => r.from === name), `${name}: hija`);
  check(row[6].includes('padre') === composite.some((r) => r.to === name), `${name}: padre`);
  const cited = (row[10].match(/H-\d+/g) ?? []).map((id) => levels.indexOf(findings.get(id)));
  check(row[11] === levels[Math.min(4, ...cited)], `${name}: severidad`);
}
check(rows.length === tables.size && seen.size === owners.size, 'faltan tablas en la matriz');

// Orden de creación.
const order = read('docs/db/ORDEN_ESQUEMAS.md')
  .map((l) => l.match(/^\| \d+ \| \d+ \| `(\S+)` \|/)?.[1])
  .filter(Boolean);
check(order.length === tables.size && new Set(order).size === tables.size, 'orden incompleto');
const deferred = refs.filter((r) => r.from !== r.to && order.indexOf(r.to) > order.indexOf(r.from));
check(
  deferred.map((r) => r.column).join() === 'tarifa_contratada_actual_id',
  'orden: dependencia sin resolver',
);

// Tablas detenidas y las que dependen de ellas por un `Ref`.
const blocked = new Set(rows.filter((r) => r[11] === 'BLOQUEANTE').map((r) => r[0].match(/`(\S+)`/)[1]));
const dependent = new Set();
for (let size = -1; size !== dependent.size; ) {
  size = dependent.size;
  for (const { from, to } of refs)
    if (!blocked.has(from) && (blocked.has(to) || dependent.has(to))) dependent.add(from);
}
const ready = tables.size - blocked.size - dependent.size;
const summary = audit.find((l) => l.includes('bloqueantes detienen')) ?? '';
check(
  [`detienen ${blocked.size} `, `Otras ${dependent.size} `, `Las ${ready} `].every((s) => summary.includes(s)),
  'resumen de tablas migrables',
);

console.log(`Tablas: ${seen.size}/${tables.size} (filas: ${rows.length}); trazabilidad: ${owners.size}; Ref: ${refs.length}`);
console.log(`Por esquema: ${count(rows.map((r) => r[0].slice(1).split('.')[0]))}`);
console.log(`Hallazgos: ${findings.size} ${count([...findings.values()])}`);
console.log(`Filas por severidad: ${count(rows.map((r) => r[11]))}`);
console.log(`Orden: ${order.length}/${tables.size}; FK diferidas por ciclo: ${deferred.length}`);
console.log(`Migración: ${blocked.size} detenidas, ${dependent.size} dependientes, ${ready} migrables`);
console.log(errors.length ? `ERRORES:\n${errors.join('\n')}` : 'OK: 0 errores');
process.exitCode = errors.length ? 1 : 0;
```

Salida:

```text
Tablas: 111/111 (filas: 111); trazabilidad: 111; Ref: 250
Por esquema: {"plataforma":19,"comercial":19,"rh":60,"comunicaciones":9,"documentos":4}
Hallazgos: 55 {"ALTA":17,"MEDIA":25,"BLOQUEANTE":9,"BAJA":4}
Filas por severidad: {"ALTA":68,"BLOQUEANTE":18,"MEDIA":23,"—":2}
Orden: 111/111; FK diferidas por ciclo: 1
Migración: 18 detenidas, 14 dependientes, 79 migrables
OK: 0 errores
```
