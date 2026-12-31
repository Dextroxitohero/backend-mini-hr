# Orden de creación de esquemas y tablas (preliminar)

Insumo para DB-01-002 y X-P0-03. **No es una migración.** Sale de los 250 `Ref` del DBML v3.5 más las 67 FK que faltan (C-1 y C-3); los números de línea son del DBML.

## 1. Esquemas

Crear primero los cinco esquemas vacíos: `plataforma`, `comercial`, `rh`, `comunicaciones`, `documentos`. **No se puede terminar un esquema antes de empezar el siguiente**, porque se referencian entre sí:

| Desde ↓ / hacia → | plataforma | comercial | rh | comunicaciones | documentos |
|---|---|---|---|---|---|
| **plataforma** | · | 0 | 5 | 0 | 0 |
| **comercial** | 11 | · | 7 | 0 | 0 |
| **rh** | 31 | 0 | · | 0 | 3 |
| **comunicaciones** | 7 | 1 | 3 | · | 0 |
| **documentos** | 1 | 0 | 1 | 0 | · |

`plataforma`, `rh` y `documentos` forman ciclos **entre esquemas**: `plataforma` ↔ `rh`, `rh` ↔ `documentos` y `plataforma` → `rh` → `documentos` → `plataforma`. No son ciclos entre tablas; se resuelven ordenando por tabla.

## 2. Ciclos entre tablas

| Ciclo | `Ref` | Cómo romperlo |
|---|---|---|
| `comercial.suscripciones` ↔ `comercial.tarifas_contratadas` | L1670 y L1673 | Crear `suscripciones` sin la FK de `tarifa_contratada_actual_id`, que es opcional; crear `tarifas_contratadas`; añadir la FK al final (C-8) |
| `rh.departamentos` sobre sí misma | L1579 | La FK puede ir en la creación; columna opcional |
| `rh.puestos` sobre sí misma | L1582 | La FK puede ir en la creación; columna opcional |
| `rh.marcajes` sobre sí misma | L1599 | La FK puede ir en la creación; columna opcional |
| `documentos.documentos_empleado` sobre sí misma | L1734 | La FK puede ir en la creación; columna opcional |

**Ciclo posible:** si `rh.registros_patronales.centro_trabajo_id` (L930) recibiera un `Ref`, se cerraría un ciclo con `rh.centros_trabajo` (L1653). Este orden no lo incluye (DA-10).

## 3. Orden por dependencias

Cada tabla solo depende de niveles anteriores, salvo la FK diferida del §2. Las tablas de un mismo nivel no dependen entre sí.

| N.º | Nivel | Tabla | Módulo · fase |
|---|---|---|---|
| 1 | 0 | `plataforma.tenants` | 03-tenants · P1 |
| 2 | 0 | `plataforma.usuarios` | 04-users · P1 |
| 3 | 0 | `plataforma.modulos` | 08-plans-pricing · P2 |
| 4 | 0 | `comercial.planes` | 08-plans-pricing · P2 |
| 5 | 0 | `comercial.stripe_webhook_events` | 10-billing-stripe · P2 |
| 6 | 0 | `rh.normas_laborales` | 17-schedules · P5 |
| 7 | 0 | `comunicaciones.canales_comunicacion` | 07-notifications · P1 |
| 8 | 1 | `plataforma.configuraciones_tenant` | 03-tenants · P1 |
| 9 | 1 | `plataforma.roles` | 05-rbac · P1 |
| 10 | 1 | `plataforma.permisos` | 05-rbac · P1 |
| 11 | 1 | `plataforma.administradores_plataforma` | 05-rbac · P1 |
| 12 | 1 | `plataforma.tenant_modulos` | 09-subscriptions · P2 |
| 13 | 1 | `plataforma.desafios_auth` | 02-auth · P1 |
| 14 | 1 | `plataforma.sesiones_auth` | 02-auth · P1 |
| 15 | 1 | `comercial.precios_plan` | 08-plans-pricing · P2 |
| 16 | 1 | `comercial.stripe_clientes` | 10-billing-stripe · P2 |
| 17 | 1 | `comercial.modulos_plan` | 08-plans-pricing · P2 |
| 18 | 1 | `rh.empresas` | 13-companies · P3 |
| 19 | 1 | `rh.tipos_ausencia` | 21-hr-benefits · P6 |
| 20 | 1 | `rh.tabla_vacaciones` | 21-hr-benefits · P6 |
| 21 | 1 | `rh.catalogo_beneficios` | 21-hr-benefits · P6 |
| 22 | 1 | `rh.catalogo_prestaciones` | 21-hr-benefits · P6 |
| 23 | 1 | `rh.cursos` | 22-safety-training · P6 |
| 24 | 1 | `rh.tipos_jornada` | 17-schedules · P5 |
| 25 | 1 | `rh.etapas_normativas_jornada` | 17-schedules · P5 |
| 26 | 1 | `comunicaciones.plantillas_mensaje` | 07-notifications · P1 |
| 27 | 1 | `comunicaciones.tarifas_comunicacion` | 07-notifications · P1 |
| 28 | 1 | `comunicaciones.paquetes_comunicacion` | 07-notifications · P1 |
| 29 | 1 | `documentos.tipos_documento` | 20-documents · P4 |
| 30 | 1 | `documentos.archivos` | 20-documents · P4 |
| 31 | 2 | `plataforma.rol_permisos` | 05-rbac · P1 |
| 32 | 2 | `plataforma.auditoria_eventos` | 12-audit · P1 |
| 33 | 2 | `plataforma.invitaciones` | 06-invitations · P1 |
| 34 | 2 | `comercial.escalas_empleados` | 08-plans-pricing · P2 |
| 35 | 2 | `comercial.acuerdos_comerciales` | 08-plans-pricing · P2 |
| 36 | 2 | `rh.empleados` | 16-employees · P4 |
| 37 | 2 | `rh.horarios` | 17-schedules · P5 |
| 38 | 2 | `rh.reglas_jornada` | 17-schedules · P5 |
| 39 | 2 | `rh.capacitaciones` | 22-safety-training · P6 |
| 40 | 2 | `rh.registros_patronales` | 13-companies · P3 |
| 41 | 2 | `rh.politicas_marcaje` | 18-attendance · P5 |
| 42 | 2 | `rh.domicilios_fiscales_empresa` | 13-companies · P3 |
| 43 | 2 | `rh.conceptos_compensacion` | 21-hr-benefits · P6 |
| 44 | 2 | `comunicaciones.whatsapp_cuentas_empresa` | 24-whatsapp · P8 |
| 45 | 3 | `plataforma.membresias_tenant` | 04-users · P1 |
| 46 | 3 | `plataforma.enrolamientos_faciales` | 23-facial · P7 |
| 47 | 3 | `comercial.precios_acuerdo` | 08-plans-pricing · P2 |
| 48 | 3 | `comercial.suscripciones` | 09-subscriptions · P2 |
| 49 | 3 | `rh.centros_trabajo` | 13-companies · P3 |
| 50 | 3 | `rh.domicilios_empleado` | 16-employees · P4 |
| 51 | 3 | `rh.contactos_emergencia` | 16-employees · P4 |
| 52 | 3 | `rh.consentimientos_empleado` | 16-employees · P4 |
| 53 | 3 | `rh.contratos` | 16-employees · P4 |
| 54 | 3 | `rh.solicitudes_tiempo` | 21-hr-benefits · P6 |
| 55 | 3 | `rh.beneficios_empleado` | 21-hr-benefits · P6 |
| 56 | 3 | `rh.pagos_prestacion` | 21-hr-benefits · P6 |
| 57 | 3 | `rh.afiliaciones` | 16-employees · P4 |
| 58 | 3 | `rh.perfiles_salud` | 22-safety-training · P6 |
| 59 | 3 | `rh.examenes_salud` | 22-safety-training · P6 |
| 60 | 3 | `rh.entregas_equipo` | 22-safety-training · P6 |
| 61 | 3 | `rh.incidentes_laborales` | 22-safety-training · P6 |
| 62 | 3 | `rh.participaciones_capacitacion` | 22-safety-training · P6 |
| 63 | 3 | `rh.datos_fiscales_empleado` | 16-employees · P4 |
| 64 | 3 | `rh.cuentas_bancarias_empleado` | 16-employees · P4 |
| 65 | 3 | `comunicaciones.preferencias_notificacion` | 07-notifications · P1 |
| 66 | 3 | `comunicaciones.mensajes` | 07-notifications · P1 |
| 67 | 3 | `documentos.documentos_empleado` | 20-documents · P4 |
| 68 | 4 | `plataforma.membresia_roles` | 05-rbac · P1 |
| 69 | 4 | `plataforma.accesos_soporte` | 12-audit · P1 |
| 70 | 4 | `plataforma.perfiles_biometricos_faciales` | 23-facial · P7 |
| 71 | 4 | `comercial.cambios_suscripcion` | 09-subscriptions · P2 |
| 72 | 4 | `comercial.movimientos_cupo` | 09-subscriptions · P2 |
| 73 | 4 | `comercial.facturas_suscripcion` | 10-billing-stripe · P2 |
| 74 | 4 | `comercial.tarifas_contratadas` | 08-plans-pricing · P2 |
| 75 | 4 | `comercial.suscripcion_empresas` | 09-subscriptions · P2 |
| 76 | 4 | `rh.departamentos` | 15-organization · P4 |
| 77 | 4 | `rh.movimientos_saldo` | 21-hr-benefits · P6 |
| 78 | 4 | `rh.calendarios_laborales` | 17-schedules · P5 |
| 79 | 4 | `comunicaciones.consumos_comunicacion` | 07-notifications · P1 |
| 80 | 4 | `documentos.accesos_documento` | 20-documents · P4 |
| 81 | 5 | `comercial.suscripcion_items` | 09-subscriptions · P2 |
| 82 | 5 | `comercial.pagos_suscripcion` | 10-billing-stripe · P2 |
| 83 | 5 | `comercial.cfdis_suscripcion` | 10-billing-stripe · P2 |
| 84 | 5 | `comercial.renovaciones_suscripcion` | 09-subscriptions · P2 |
| 85 | 5 | `rh.puestos` | 15-organization · P4 |
| 86 | 5 | `rh.dias_festivos` | 17-schedules · P5 |
| 87 | 5 | `rh.versiones_horario` | 17-schedules · P5 |
| 88 | 5 | `comunicaciones.compras_paquete_comunicacion` | 07-notifications · P1 |
| 89 | 6 | `comercial.renovacion_detalle_empresas` | 09-subscriptions · P2 |
| 90 | 6 | `rh.asignaciones_puesto` | 15-organization · P4 |
| 91 | 6 | `rh.horario_dias` | 17-schedules · P5 |
| 92 | 6 | `rh.puesto_horarios` | 15-organization · P4 |
| 93 | 7 | `rh.horario_tramos` | 17-schedules · P5 |
| 94 | 7 | `rh.asignaciones_jornada` | 17-schedules · P5 |
| 95 | 7 | `rh.salarios` | 16-employees · P4 |
| 96 | 7 | `rh.pausas_horario` | 17-schedules · P5 |
| 97 | 7 | `rh.relaciones_reporte` | 15-organization · P4 |
| 98 | 7 | `rh.movimientos_compensacion` | 21-hr-benefits · P6 |
| 99 | 8 | `rh.turnos_programados` | 17-schedules · P5 |
| 100 | 8 | `rh.politicas_tolerancia` | 19-reviews · P5 |
| 101 | 8 | `rh.transiciones_horario_norma` | 17-schedules · P5 |
| 102 | 9 | `rh.marcajes` | 18-attendance · P5 |
| 103 | 9 | `rh.asistencias` | 18-attendance · P5 |
| 104 | 9 | `rh.sesiones_jornada` | 18-attendance · P5 |
| 105 | 10 | `plataforma.verificaciones_faciales` | 23-facial · P7 |
| 106 | 10 | `rh.horas_extra` | 18-attendance · P5 |
| 107 | 10 | `rh.solicitudes_correccion_marcaje` | 19-reviews · P5 |
| 108 | 10 | `rh.solicitudes_revision_asistencia` | 19-reviews · P5 |
| 109 | 11 | `rh.aprobaciones_horas_extra` | 18-attendance · P5 |
| 110 | 11 | `rh.decisiones_revision_asistencia` | 19-reviews · P5 |
| 111 | 11 | `rh.evidencias_revision_asistencia` | 19-reviews · P5 |

Niveles: 12 (0 a 11).

## 4. Orden por fase

X-P0-03 pide migrar por módulo. Dentro de cada fase, las tablas van en el orden indicado. 14 FK apuntan a una fase posterior: se crea la columna y la FK se añade al llegar a la fase destino (C-40).

| Fase | Tablas | Orden |
|---|---|---|
| P1 | 22 | `plataforma.tenants` → `plataforma.usuarios` → `plataforma.permisos` → `comunicaciones.canales_comunicacion` → `plataforma.configuraciones_tenant` → `plataforma.membresias_tenant` → `plataforma.roles` → `plataforma.administradores_plataforma` → `comunicaciones.plantillas_mensaje` → `comunicaciones.preferencias_notificacion` → `comunicaciones.tarifas_comunicacion` → `comunicaciones.paquetes_comunicacion` → `plataforma.desafios_auth` → `plataforma.sesiones_auth` → `plataforma.rol_permisos` → `plataforma.membresia_roles` → `plataforma.accesos_soporte` → `plataforma.auditoria_eventos` → `comunicaciones.mensajes` → `comunicaciones.compras_paquete_comunicacion` → `plataforma.invitaciones` → `comunicaciones.consumos_comunicacion` |
| P2 | 21 | `plataforma.modulos` → `comercial.planes` → `comercial.acuerdos_comerciales` → `comercial.stripe_clientes` → `comercial.stripe_webhook_events` → `plataforma.tenant_modulos` → `comercial.precios_plan` → `comercial.precios_acuerdo` → `comercial.modulos_plan` → `comercial.escalas_empleados` → `comercial.suscripciones` → `comercial.cambios_suscripcion` → `comercial.movimientos_cupo` → `comercial.facturas_suscripcion` → `comercial.tarifas_contratadas` → `comercial.suscripcion_empresas` → `comercial.suscripcion_items` → `comercial.pagos_suscripcion` → `comercial.cfdis_suscripcion` → `comercial.renovaciones_suscripcion` → `comercial.renovacion_detalle_empresas` |
| P3 | 4 | `rh.empresas` → `rh.registros_patronales` → `rh.domicilios_fiscales_empresa` → `rh.centros_trabajo` |
| P4 | 18 | `rh.empleados` → `documentos.tipos_documento` → `documentos.archivos` → `rh.departamentos` → `rh.domicilios_empleado` → `rh.contactos_emergencia` → `rh.consentimientos_empleado` → `rh.contratos` → `rh.afiliaciones` → `documentos.documentos_empleado` → `rh.datos_fiscales_empleado` → `rh.cuentas_bancarias_empleado` → `rh.puestos` → `documentos.accesos_documento` → `rh.asignaciones_puesto` → `rh.puesto_horarios` → `rh.salarios` → `rh.relaciones_reporte` |
| P5 | 25 | `rh.horarios` → `rh.calendarios_laborales` → `rh.politicas_marcaje` → `rh.tipos_jornada` → `rh.normas_laborales` → `rh.dias_festivos` → `rh.etapas_normativas_jornada` → `rh.reglas_jornada` → `rh.versiones_horario` → `rh.asignaciones_jornada` → `rh.horario_dias` → `rh.horario_tramos` → `rh.turnos_programados` → `rh.politicas_tolerancia` → `rh.pausas_horario` → `rh.transiciones_horario_norma` → `rh.marcajes` → `rh.asistencias` → `rh.sesiones_jornada` → `rh.horas_extra` → `rh.solicitudes_correccion_marcaje` → `rh.solicitudes_revision_asistencia` → `rh.aprobaciones_horas_extra` → `rh.decisiones_revision_asistencia` → `rh.evidencias_revision_asistencia` |
| P6 | 17 | `rh.tipos_ausencia` → `rh.tabla_vacaciones` → `rh.catalogo_beneficios` → `rh.catalogo_prestaciones` → `rh.perfiles_salud` → `rh.examenes_salud` → `rh.entregas_equipo` → `rh.incidentes_laborales` → `rh.cursos` → `rh.conceptos_compensacion` → `rh.solicitudes_tiempo` → `rh.beneficios_empleado` → `rh.pagos_prestacion` → `rh.capacitaciones` → `rh.movimientos_compensacion` → `rh.movimientos_saldo` → `rh.participaciones_capacitacion` |
| P7 | 3 | `plataforma.enrolamientos_faciales` → `plataforma.perfiles_biometricos_faciales` → `plataforma.verificaciones_faciales` |
| P8 | 1 | `comunicaciones.whatsapp_cuentas_empresa` |

Las cuatro tablas comerciales de `comunicaciones` (`comunicaciones.tarifas_comunicacion`, `comunicaciones.paquetes_comunicacion`, `comunicaciones.consumos_comunicacion`, `comunicaciones.compras_paquete_comunicacion`) figuran en P1 por su módulo, pero esperan a D-13 (DA-18). Si se posponen a P2, van después de `comercial.facturas_suscripcion` y su FK a facturas ya no se difiere.

FK diferidas entre fases:

| Columna | Línea | De → a | Destino | Se añade en |
|---|---|---|---|---|
| `plataforma.membresias_tenant.empleado_id` | L1548 | P1 → P4 | `rh.empleados` | P4 |
| `plataforma.permisos.modulo_id` | L1549 | P1 → P2 | `plataforma.modulos` | P2 |
| `comercial.movimientos_cupo.empleado_id` | L1571 | P2 → P4 | `rh.empleados` | P4 |
| `comunicaciones.preferencias_notificacion.empleado_id` | L1638 | P1 → P4 | `rh.empleados` | P4 |
| `comunicaciones.mensajes.empleado_id` | L1641 | P1 → P4 | `rh.empleados` | P4 |
| `comunicaciones.compras_paquete_comunicacion.factura_id` | L1647 | P1 → P2 | `comercial.facturas_suscripcion` | P2 |
| `rh.centros_trabajo.responsable_empleado_id` | L1652 | P3 → P4 | `rh.empleados` | P4 |
| `comercial.acuerdos_comerciales.empresa_id` | L1668 | P2 → P3 | `rh.empresas` | P3 |
| `comercial.suscripcion_items.empresa_id` | L1671 | P2 → P3 | `rh.empresas` | P3 |
| `comercial.tarifas_contratadas.empresa_id` | L1674 | P2 → P3 | `rh.empresas` | P3 |
| `rh.puesto_horarios.version_horario_id` | L1752 | P4 → P5 | `rh.versiones_horario` | P5 |
| `comercial.suscripcion_empresas.empresa_id` | L1779 | P2 → P3 | `rh.empresas` | P3 |
| `comercial.renovacion_detalle_empresas.empresa_id` | L1782 | P2 → P3 | `rh.empresas` | P3 |
| `comercial.suscripciones.empresa_id` | L1784 | P2 → P3 | `rh.empresas` | P3 |

## 5. Tablas nuevas, si se aprueban

- `plataforma.membresia_empresas` e `invitacion_empresas` (C-11): en P3, después de `rh.empresas`.
- Outbox (C-23): en P1, después de `plataforma.tenants`.
- Factores MFA (C-14): en P1, después de `plataforma.usuarios`.

## 6. En cada migración

1. Tabla con PK, obligatoriedad y `CHECK`.
2. `UNIQUE (tenant_id, id)` si es padre, antes de crear sus hijas.
3. FK compuestas e índices.
4. RLS, política y permisos **en la misma migración**: ninguna tabla debe quedar creada sin política.
5. FK diferidas que ya tengan su tabla destino.

El verificador de la [auditoría](AUDITORIA_DBML_v3.5.md#verificador) comprueba que las 111 tablas aparecen una vez y que ninguna va antes que sus dependencias.
