# Tarifas y pre-facturación de diciembre de 2026

## Auditoría del flujo

| Flujo | Origen de la sesión | Origen de los importes |
|---|---|---|
| Catálogo público y administración | Servicio y duración del catálogo | Versión vigente de la tarifa en Europe/Madrid |
| Google Calendar, semana y mes | Fecha de realización en Europe/Madrid, servicio identificado en el evento y duración efectiva | Tarifa vigente y, si existe, importe pactado o personalizado de la sesión |
| Pre-factura y revisión administrativa | Sesiones del colaborador en el mes, con sus exclusiones | Precio de facturación por sesión y cálculo del centro, IVA e IRPF |
| Envío, panel de administración y PDF | Sesiones y conceptos fijados en la factura presentada | Importes calculados por el servidor y guardados en el snapshot |

El catálogo de Neon contiene individual de 60 minutos, pareja de 60 y 90, familiar y grupal de 90 y EMDR de 75. Solo se dispone de una fecha de cambio verificada para la tarifa individual ordinaria, que pasa de 55 € a 60 € el 1 de diciembre. Las demás tarifas se inicializan con el valor publicado observado para mantener su disponibilidad histórica.

El ajuste de pre-factura se guarda en campos nuevos de `session_payments`. La auditoría conserva el importe anterior y el nuevo. La restauración selecciona la tarifa de la fecha de la sesión. Los campos históricos de pago siguen disponibles para conciliación. Las facturas presentadas se identifican por colaborador y período o por la pertenencia de la sesión a un snapshot.

## Gestión de tarifas desde administración

Decisiones confirmadas el 3 de diciembre de 2026: un evento de 60 minutos sin servicio identificado usa la tarifa individual vigente; uno de 90 minutos usa una tarifa interna de respaldo, inicialmente 80 €. Ambos son datos editables.

- Un evento que nombra el servicio (encabezado del título, etiqueta `[servicio: …]` o propiedad `session_type`) se tarifica por servicio, duración y fecha. Un texto libre que contenga el nombre de un servicio no cuenta.
- Un evento sin servicio se tarifica con la regla de su duración (`pricing_assignment_rules`). Sin regla aplicable queda como «Tarifa sin resolver» para revisión manual.
- Las tarifas tienen vigencia (por defecto, hoy en Europe/Madrid) y visibilidad web independiente de la facturación. Las internas no se publican.
- Cada cambio de importe, regla o visibilidad queda en `tariff_change_log` con valor anterior, nuevo, vigencia y administrador.
- Un cambio con vigencia anterior a hoy muestra su impacto sobre las sesiones pendientes (hasta 366 días desde hoy) y solo se guarda al confirmarlo; si el impacto cambia entre la revisión y la confirmación, hay que revisarlo de nuevo.
- No se mueven con las tarifas: precios personalizados, tarifa fijada al registrar un cobro (`billing_frozen_price`), importes cobrados ni facturas emitidas.

## Dry-run del 3 de diciembre de 2026

Consulta reproducible en [billing-december-2026-dry-run.sql](billing-december-2026-dry-run.sql). Ejecutada en Neon con el rol de solo lectura y `transaction_read_only=on`. Los recuentos se agrupan por colaborador y usan `COALESCE(modified_price, original_price)`. Los importes brutos son valores de sesión almacenados. El efecto sobre una liquidación depende de la inclusión de cada sesión y los porcentajes aplicables.

| Colaborador | Registros a 55 € | Registros a 60 € | Registros a 90 € | Bruto registrado | Diferencia bruta si se confirman las sesiones a 55 € | Diferencia respaldada por la evidencia actual |
|---|---:|---:|---:|---:|---:|---:|
| Christian Ayuste | 1 | 4 | 1 | 385 € | +5 € | 0 € |
| Elisabet Vidal | 0 | 12 | 0 | 720 € | 0 € | 0 € |
| Miriam Expósito | 1 | 0 | 0 | 55 € | +5 € | 0 € |
| **Total** | **2** | **16** | **1** | **1.160 €** | **+10 €** | **0 €** |

- En ningún registro se pudo vincular el servicio mediante la tabla `sessions`. El período de diciembre, almacenado como mes `11`, no tiene facturas presentadas y ninguno de los 19 registros aparece en un snapshot de factura. A fecha de la consulta tampoco había registros posteriores a diciembre.
- El registro de 55 € de Christian tiene una marca de cobro en efectivo en la auditoría. La consulta de Google Calendar en solo lectura confirma un evento activo de 60 minutos cuyo servicio no está identificado. La fila de 90 € tiene una marca de transferencia y fecha de pago.
- La fila de 55 € de Miriam tiene `modified_price=55` y estado de pago pendiente. El Calendar principal devolvió HTTP 404 para el evento. Su valor registrado se conserva hasta que se aclare si corresponde a una tarifa ordinaria, un descuento o un precio pactado.
- Las 12 filas de Elisabet ya computan a 60 €. Siete conservan un original de 55 € y un precio modificado de 60 €. Se respeta ese historial, incluidos los ajustes cuyo importe coincide con la nueva tarifa.
- El campo `amount` es nulo en los 19 registros. Siete conservan fecha de transferencia y once tienen una marca de cobro. El estado técnico `unpaid`, por sí solo, es insuficiente para inferir que no hubo un cobro real.

### Situación posterior (solo lectura, misma fecha)

La tabla anterior es la foto inicial. En una consulta posterior diciembre tenía 19 filas: 4 en efectivo, 8 pendientes y 7 por transferencia, con `amount` nulo. Los dos registros de 55 € siguen sin modificar hasta que el centro aclare su naturaleza.

Agregado de Calendar con las reglas nuevas simuladas en memoria (sin datos personales):

| Mes | Sesiones facturables | Con tarifa | Sin tarifa (duración no estándar) |
|---|---:|---:|---|
| Octubre | 213 | 208 | 300 min ×2, 120, 91 y 75 min |
| Noviembre | 201 | 201 | — |
| Diciembre | 163 | 162 | 120 min ×1 |

La detección de colaborador es más estricta que la anterior: una etiqueta `/…/` desconocida o un título que nombra a dos colaboradores no decide la asignación. En ese caso decide la propiedad ya registrada: el cobro de la sesión o una factura emitida que la incluya, siempre que todos los registros señalen a la misma persona. Sin registro, la sesión queda sin asignar y aparece en «Pendiente de revisión» en Gestión de pagos (solo administración, fuera de los totales).

Verificación en solo lectura sobre Calendar y Neon (octubre a diciembre): la sesión del 2 de octubre conserva su colaborador por el cobro registrado. Las del 5 y 24 de noviembre nombran a dos colaboradores y no tienen registro: quedan pendientes de revisión hasta corregir la etiqueta en Calendar. El resto de asignaciones coincide con la versión anterior.

Una sesión de duración sin regla (hay una de 120 minutos en diciembre) figura como «Tarifa sin resolver», se cuenta en «Pendiente de revisión» y bloquea la factura. Para resolverla: Precios y tarifas, crear una tarifa interna de 120 minutos y asignarla en «Sesiones sin servicio identificado», o fijar un precio personalizado en la sesión.

## Aplicación controlada de correcciones

Tras la revisión del centro, confirmar para cada caso el colaborador, la fecha de Calendar, el servicio, la duración y la naturaleza del importe previo. Con la identidad de la sesión y la tarifa confirmadas, usar **Restablecer tarifa** en la pre-factura cuando esté disponible. La operación valida propiedad y estado documental, aplica la tarifa vigente y genera auditoría y notificación. Si el evento no está disponible o sigue sin tipificar, revisar primero el registro con administración.

Si la corrección se procesa mediante SQL tras el production gate, preparar en una transacción una lista explícita de identificadores aprobados con su colaborador y fecha esperados. Adquirir el mismo bloqueo transaccional del colaborador que usa la aplicación (`pg_advisory_xact_lock(617340, therapist_id)`) en orden de colaborador. Verificar el precio fuente de 55 €, la vigencia individual de 60 €, el estado del ajuste y la ausencia de facturas para el período registrado, el período de Calendar y cualquier snapshot que contenga la sesión. Bloquear las filas con `FOR UPDATE`. Si alguna condición falla o el número de filas no coincide con la lista, revertir la transacción completa. Aplicar solo el ajuste de pre-factura y registrar el actor y los importes anterior y posterior junto con la notificación de administración. La lista aprobada está vacía con la evidencia actual.

## Migración, comprobación y rollback

El frontend de producción sirve `client/build`, versionado en git: cada despliegue de frontend exige reconstruirlo, prerenderizarlo y confirmarlo.

1. Pasar `npm run test:billing` y `npm run test:security` en `server/`, las pruebas de `client/` y la aceptación desde la interfaz.
2. Construir y prerenderizar (desde la raíz del repositorio):
   - Arrancar la API pública de solo lectura: `NODE_PATH=server/node_modules node .agents/tools/prerender-public-api.cjs`.
   - En `client/`, definir `PUPPETEER_EXECUTABLE_PATH` con la ruta de Chrome y ejecutar `npm run build`.
   - Exigir `Prerender finished. Failures: 0`. Sin Chrome o sin la API el script termina con éxito y deja páginas vacías.
3. Repetir el dry-run y preparar un punto de restauración en Neon.
4. Comprobar en solo lectura: `SELECT count(*) FROM sessions WHERE session_date >= '2026-12-01'` (0 el 3 de diciembre; si hubiera filas, revisarlas) y la huella de facturas: `SELECT count(*), md5(string_agg(md5(i::text), '' ORDER BY id)) FROM invoice_submissions i WHERE id <= 117` (89, `acfc2ada72a30fff15927131a0c2a3de`).
5. En la misma ventana, sin ediciones de pagos ni emisión de facturas: aplicar `server/migrations/20261203_effective_pricing.sql`, después `server/migrations/20261203_billing_price_overrides.sql`, y desplegar backend y frontend. No ejecutar la sincronización de Calendar entre la migración y el despliegue. El código nuevo no funciona sin las migraciones y la versión anterior pierde los valores por defecto de `sessions` y `session_payments`.
6. Comprobar: huella de facturas idéntica, vigencias 55/60 € de la individual, reglas de 60 y 90 minutos, catálogo público sin la tarifa interna, «Pendiente de revisión», pre-factura, ajuste y restablecimiento.
7. Rollback: pausar ajustes y emisión, conservar el esquema, exportar `pricing_rates`, `tariff_change_log` y la auditoría, copiar a `pricing.price` la tarifa vigente y revertir el commit de facturación (código y `client/build`) sin revertir el de seguridad. La tarifa interna queda con `pricing.is_active=false`. Antes de usar la versión anterior, restaurar sus valores por defecto: `ALTER TABLE sessions ALTER COLUMN price SET DEFAULT 55.00, ALTER COLUMN session_type SET DEFAULT 'individual'; ALTER TABLE session_payments ALTER COLUMN original_price SET DEFAULT 55.00;`
8. Para corregir una tarifa, publicar una nueva versión desde administración. Ante una factura emitida, conservar el snapshot y seguir el procedimiento de rectificación.

Las migraciones y correcciones en producción requieren la aprobación expresa del production gate.

## Gate local y aceptación

El gate usa un PostgreSQL desechable en `127.0.0.1:55439` con superusuario de confianza `billing_qa`:

```
cd server
npm run test:billing
```

Aceptación desde la interfaz: arrancar `backend-sintetico` y `frontend` (`.claude/launch.json`); las cuentas de prueba están en `server/test-fixtures/synthetic-app.js`. Cambiar la individual a 65 € y el respaldo de 90 a 85 € con fechas futuras; comprobar sesiones anteriores y posteriores, factura emitida, precio personalizado y diálogo de impacto retroactivo; restaurar los valores.

## Validación local del 3 de diciembre de 2026

- Gate de facturación: 29 de 29 sobre PostgreSQL 14 local (Neon usa PostgreSQL 17). Incluye propiedad registrada, ambigüedad y el caso de 120 minutos.
- Pruebas de `client/`: 12 de 12, incluida `App.test.js` (mapeo en Jest de `sileo/styles.css` y `axios`).
- Prerender en una copia aislada con la API pública de solo lectura: 23 rutas, 0 fallos. Comparado con la web publicada, títulos, canonicals y datos estructurados no retroceden; blog, talleres y terapeutas pasan a tener contenido. Cambio intencionado en `/terapia-online`: el HTML estático ya no incluye importes (se cargan en el navegador).
- Facturas en Neon (solo lectura): 89; 64 heredadas sin snapshot ni tratamiento de IVA (ids 1 a 84) y 25 con snapshot v1, todas con subtotal, total y suma de sesiones coherentes.
- `test_vat_invoicing.cjs` con el rol de solo lectura: 19 correctos. T13 y T21 fallan porque exigen el recuento fijo de 65 facturas; la propiedad que protegen (ningún backfill sobre las heredadas) se cumple con las consultas anteriores.
- Aceptación desde la interfaz: 60→65 € y 80→85 € futuros aplicados por fecha, cambio retroactivo previsualizado y confirmado, factura emitida idéntica, 48 € personalizado y 60 € cobrado conservados, edición y restablecimiento desde la cuenta de terapeuta, tarifa interna ausente de la web pública, valores restaurados, y tarifa y regla de 120 minutos creadas desde administración.
- Diciembre en Neon: los dos registros que computan a 55 € siguen sin modificar.

## Limitaciones conocidas

- Los 25 snapshots v1 existentes no guardan identificador ni fecha de sesión: no sirven como prueba de propiedad. Para el histórico la prueba disponible son los cobros registrados; las facturas nuevas sí guardan el identificador.
- El porcentaje del centro llega desde el cliente al emitir.
- Los scripts de inicialización de base de datos no crean `pricing_rates`; una base nueva necesita las migraciones.

Las pruebas de escritura usaron datos sintéticos. No se escribieron datos en Neon ni se ejecutaron despliegues.
