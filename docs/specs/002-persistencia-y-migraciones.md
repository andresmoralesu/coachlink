# Spec 002: Persistencia y migraciones (fase 1)

- Estado: cumplida con desviaciones (ver "Desviaciones y hallazgos")
- Fecha: 2026-11-30 (cerrada el 2026-12-01)
- Depende de: ADR-0007 (acceso a datos y migraciones, aceptado), ADR-0004 (hosting), spec 001 (esqueleto desplegado)
- Cierra: la verificación de ADR-0007, que pasa a aceptado cuando se cumplan los criterios C5 a C9 y se anote el resultado en el registro

## Problema y objetivo

La API solo tiene `/health` y `/ready`: no tiene esquema ni capa de datos. ADR-0007 decidió Kysely sobre `pg` y migraciones que se ejecutan al arrancar, pero dos de sus supuestos no están verificados (que el Migrator evita que dos arranques simultáneos apliquen la misma migración, y que una migración rota deja en pie la versión anterior en Render) y un tercero es nuevo (migrar a través de la cadena pooled de Neon).

**Objetivo:** dejar la capa de datos mínima y real: Kysely conectado, la primera migración (`workout_logs`, tal como se validó en el spike), las migraciones aplicadas al arrancar con fallo rápido, y pruebas de integración contra un Postgres real que se ejecuten **siempre** en CI. Al terminar, ADR-0007 pasa a aceptado con mediciones. Esta spec no añade endpoints.

## Fuera de alcance

- Endpoints de sincronización (insertar y traer cambios) y su contrato: spec propia. Aquí solo existen las funciones de datos si hacen falta para las pruebas.
- Usuarios, entrenadores, claves foráneas y autenticación: `workout_logs.client_id` queda sin clave foránea, como en el spike.
- Resolución de conflictos y el caso de la fila confirmada tarde con un `updated_at` anterior al cursor (riesgo anotado en ADR-0007).
- Generador de tipos desde la base (`kysely-codegen`): solo si el criterio de "qué haría cambiar de opinión" de ADR-0007 se cumple.
- Pre-Deploy Command de Render (de pago) y el cambio de `sslmode` para `pg` v9: deuda anotada en ADR-0007, se atiende al actualizar `pg`.

## Criterios de aceptación

Cada criterio indica cómo se comprueba. Los que dependen de Render o Neon se anotan en el registro de verificación.

**Capa de datos**

- **C1. Kysely conectado.** La API crea un cliente Kysely a partir de `DATABASE_URL` y el tipo `DatabaseSchema` vive en `apps/api/src/db/schema.ts`. Se comprueba con `pnpm typecheck` y con una prueba de integración que lee de `workout_logs`.
- **C2. Primera migración.** Existe la migración `001` que crea `workout_logs` (esquema del spike: columnas, `UNIQUE (client_id, device_op_id)`, los dos `CHECK` y el índice `(client_id, updated_at, id)`), con `up` y `down`, registrada de forma estática. Prueba: aplicar dos veces sin error, revertir, reaplicar (igual que en el spike).

**Migrar al arrancar**

- **C3. Fallo rápido.** El arranque ejecuta las migraciones pendientes antes de escuchar. Si fallan, el proceso registra el error (sin valores de configuración) y sale con código 1. Prueba automática con un registro de migraciones que falla a propósito: el proceso termina con código distinto de 0 y no abre el puerto.
- **C4. `/health` no cambia.** Sigue sin consultar la base de datos y devolviendo `version`; `/ready` sigue siendo el que la consulta. Prueba: los tests de `/health` y `/ready` existentes pasan sin modificarse.

**CI**

- **C5. Postgres real en CI, sin omisiones.** El job `verify` levanta un contenedor de Postgres y las pruebas de integración se ejecutan allí. Si faltan las variables de conexión en CI, el job **falla** en vez de omitir las pruebas (en el spike las pruebas de base de datos aparecieron como "skipped" en dos ocasiones sin que nada avisara). Se anota cuántos segundos añade al CI.

**Verificaciones de ADR-0007**

- **C6. Arranques simultáneos.** Dos migradores lanzados a la vez contra el mismo Postgres: no hay error, la migración queda registrada una sola vez y la tabla existe. Si el Migrator no lo garantiza, el resultado se anota y se añade un bloqueo explícito antes de cerrar la spec.
- **C7. Migración rota en Render.** Con una migración que falla al arrancar (provocada desde el entorno, sin fusionar código roto; ver Diseño mínimo), Render no sustituye la versión en marcha, `/health` de la anterior sigue respondiendo y la prueba posterior agota su tiempo máximo y falla. Se anota cuánto tarda en caerse el contenedor.
- **C8. Compatibilidad hacia atrás.** Prueba automática: sobre el esquema de una migración aditiva (una columna nueva con valor por defecto o nula), las consultas de la versión anterior siguen funcionando. Es la versión automatizada de la verificación diferida de ADR-0004; la prueba en Render con rollback queda para la primera migración aditiva real.
- **C9. Migrar a través de la cadena pooled de Neon.** Aplicar y revertir la migración `001` contra la rama `dev` de Neon usando la cadena pooled actual. Si falla (el pooler no admite algunas operaciones de sesión), se documenta el fallo y se añade una segunda variable con la cadena directa solo para migrar, antes de cerrar la spec.

## Diseño mínimo

**Estructura** (a confirmar leyendo el código actual de `app.ts` y `server.ts` antes de empezar):

- `apps/api/src/db/schema.ts`: la interfaz `DatabaseSchema` escrita a mano.
- `apps/api/src/database.ts`: crea el cliente Kysely con el `Pool` de `pg` y lo expone junto a `ping()` y `close()`.
- `apps/api/src/db/migrator.ts` (registro estático, importación desde `kysely/migration`), `apps/api/src/db/run-migrations.ts` (convierte el `{ error }` de Kysely en una excepción) y `apps/api/src/db/migrations/001-workout-logs.ts`.
- Secuencia de arranque: leer la configuración, crear el cliente, `migrateToLatest()`, construir la app y escuchar. Cualquier error antes de escuchar termina el proceso con código 1.

**Pruebas.** Las pruebas de integración usan un Postgres local en contenedor (un comando documentado en el README) y la misma variable de conexión que usa la API. Una prueba que necesita base de datos debe fallar, no omitirse, cuando está activa la variable que indica que se corre en CI.

**C7, cómo provocarlo sin fusionar código roto.** Se apunta `DATABASE_URL` en Render a la rama `dev` de Neon, donde se ha insertado a mano en la tabla de control de Kysely una fila de una migración que el código no conoce. El Migrator rechaza arrancar, el despliegue falla y se restauran la variable y la fila. Es el mismo estilo de prueba que las de la fase 0 (variable errónea desde el panel).

**Plan de PRs** (pequeños, cada uno con su `pnpm check` en verde):

1. Kysely, `db/` y la migración `001`, con sus pruebas en local (C1, C2, C8).
2. Postgres en CI y la regla de no omitir (C5), con el tiempo añadido anotado.
3. Migrar al arrancar con fallo rápido (C3, C4) y la prueba de arranques simultáneos (C6).
4. Verificaciones en Render y Neon (C7, C9), registro de resultados y paso de ADR-0007 a aceptado.

## Riesgos y preguntas abiertas

- **El pooler de Neon (C9).** El pooler (PgBouncer) puede no admitir operaciones de sesión que usa un migrador. Es el riesgo con más probabilidad de obligar a un cambio de diseño: una segunda cadena de conexión solo para migrar.
- **Bloqueo del Migrator (C6).** Se asume que hay un bloqueo al migrar; no está verificado.
- **Límite de arranque de Render.** Se midió que acepta un arranque de 90 s; el límite real no se midió. El umbral inicial de ADR-0007 para una migración es de 30 s.
- **Un solo `Pool`.** Si `/ready` ya tiene su propio `Pool`, puede ser mejor compartirlo con Kysely para no abrir conexiones de más contra Neon gratis. Decisión al leer el código.
- **Cada arranque en frío migra.** Cada vez que el servicio despierta se comprueban las migraciones pendientes y se despierta Neon (~1 s, ADR-0004). Se mide en C7 o en el primer arranque en frío posterior.
- **Pregunta abierta:** ¿la tabla `workout_logs` real nace ya en esta spec (como se propone, porque es la que se validó) o se espera a la spec de sincronización? Se propone crearla ahora para tener una migración real sobre la que probar C6, C8 y C9, sin endpoints que la usen todavía.

## Registro de verificación

Se rellena al ejecutar cada criterio.

| Criterio | Resultado | Medición |
| --- | --- | --- |
| C1. Kysely conectado | Cumplido | PR #30. `pnpm typecheck` y prueba de integración que lee de `workout_logs` con el cliente tipado. |
| C2. Primera migración (dos veces, revertir, reaplicar) | Cumplido | PR #30: aplicada dos veces sin error, `down` y `up` (`db-migrations.test.ts`). Aplicada en Neon `coachlink` el 2026-11-30 a las 21:43:22 UTC por el deploy de #32. |
| C3. Fallo rápido al arrancar | Cumplido con desviación | Automática, a nivel de función: `runMigrations` lanza con un proveedor que falla y deshace lo que alcanzó a crear (`run-migrations.test.ts`). A nivel de proceso, solo manual: local (código 1 y sin escuchar, con un puerto vacío) y Render (dos deploys fallidos: `Exited with status 1`, sin línea de escucha). No hay prueba automática del proceso. |
| C4. `/health` y `/ready` sin cambios | Cumplido | Los tests existentes pasan sin modificarse. Local y Render (deploy de #32): `/health` y `/ready` responden 200. |
| C5. Postgres real en CI, sin omisiones | Cumplido | PR #31. `verify` con Postgres 17: `db-migrations` ejecuta sus 2 pruebas. Sin `DATABASE_URL` la guarda `db-required` falla (run #67, rojo) y con ella pasa. Tiempo añadido al CI: no distinguible del ruido. Runs con Postgres: 40 a 59 s (PR: 53 a 59 s; `main`: 40 y 55 s). Runs sin Postgres: 32 a 49 s. Techo estimado: unos 10 s. |
| C6. Arranques simultáneos | Cumplido, con apoyo en el código | Dos migradores simultáneos con conexiones distintas, 5 rondas por ejecución: una sola aplicación y ningún error (`run-migrations.test.ts`, en CI). El stack de Kysely en Render muestra `runWithLock`: el Migrator toma un bloqueo. No se probó con dos instancias reales detrás del pooler. |
| C7. Migración rota en Render | Cumplido, con desviaciones y una parte sin ejercitar | 2026-12-01, en Neon `coachlink`, fila huérfana `000_huerfana` en `kysely_migration` y Manual Deploy. El proceso sale con código 1 (`corrupted migrations: previously executed migration 000_huerfana is missing`) en menos de un minuto desde el inicio del deploy, y Render marca el deploy como fallido. Render reinicia la instancia fallida en bucle (4 intentos en ~1 min, esperas de 6, 25 y 26 s). Bucle de `curl` cada 3 s durante la repetición: 75 respuestas, todas 200 (10:46:07 a 10:50:34), con el deploy fallido a las 10:47 y el exitoso a las 10:48, sin huecos. Restauración: borrar la fila; el deploy posterior queda Live (`applied: []` en el primer experimento). **No ejercitado:** la prueba posterior (Smoke) no corre en un Manual Deploy; sigue cubierta solo por la fase 0. |
| C8. Compatibilidad hacia atrás | Diferido | Con una sola migración no hay un esquema N+1 contra el cual probar. Se escribe con la migración 002, la primera aditiva. |
| C9. Migrar con la cadena pooled de Neon | Cumplido para aplicar | La 001 se aplicó por la cadena pooled en Neon `coachlink` (deploy de #32, 2026-11-30 21:43:22 UTC; `kysely_migration` con una fila). Revertir por el pooler no se probó: en producción solo se avanza (ADR-0007). |

## Desviaciones y hallazgos

**Desviaciones respecto al texto de la spec**

- **C3:** la prueba automática cubre la función `runMigrations`, no el proceso. Una prueba que lance el servidor como proceso hijo contra un puerto vacío queda como mejora posible.
- **C7:** se hizo en `coachlink` (la rama que usa Render) y sin cambiar la variable de entorno, no en `dev`, porque todavía no hay datos. Se repitió con un bucle de `curl` porque el primer intento no capturó la respuesta de la versión anterior durante la falla.
- **C8:** diferido (ver registro).
- **C9:** solo se probó aplicar, y sobre `coachlink`, no sobre `dev`.
- **Estructura:** el tipo es `DatabaseSchema` (en `schema.ts`), el cliente vive en `database.ts` y existe `run-migrations.ts`, que la spec no preveía.
- **Preguntas abiertas resueltas:** la tabla `workout_logs` nació en esta spec, y hay un solo `Pool` compartido: `db.destroy()` lo cierra.
- **PRs reales:** #30 (C1, C2), #31 (C5), #32 (C3, C4, C6 y el ajuste del check de la imagen en CI) y este (C7, C9 y el registro).

**Hallazgos**

- Un fallo de migración al arrancar no es un solo fallo: Render reinicia la instancia en bucle hasta que otro deploy la reemplaza.
- Riesgo razonado, **no medido:** si el servicio se reinicia o despierta con la tabla de control dañada, arrancará la última imagen buena, que también migra al arrancar, y quedará caído hasta restaurar la tabla.
- Arranque en frío medido una vez: unos 18 s (ADR-0004 midió ~12.5 s). Es una sola muestra, con Render y Neon dormidos.
- El check de CI que arranca la imagen usaba un `DATABASE_URL` decorativo; el fail-fast lo dejó en evidencia. Ahora migra contra el Postgres de servicio.
- Neon corre Postgres 18; CI y local usan 17. Pendiente de alinear.
- Smoke no corre en un Manual Deploy.
- El aviso de `sslmode` de `pg` aparece en cada arranque (deuda ya anotada).