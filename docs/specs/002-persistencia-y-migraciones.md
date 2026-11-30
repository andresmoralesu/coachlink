# Spec 002: Persistencia y migraciones (fase 1)

- Estado: borrador
- Fecha: 2026-11-30
- Depende de: ADR-0007 (acceso a datos y migraciones, propuesto), ADR-0004 (hosting), spec 001 (esqueleto desplegado)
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

- **C1. Kysely conectado.** La API crea un cliente Kysely a partir de `DATABASE_URL` y el tipo `Database` vive en `apps/api/src/db/`. Se comprueba con `pnpm typecheck` y con una prueba de integración que lee de `workout_logs`.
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

- `apps/api/src/db/types.ts`: la interfaz `Database` escrita a mano.
- `apps/api/src/db/client.ts`: crea el cliente Kysely con el `Pool` de `pg`.
- `apps/api/src/db/migrator.ts` y `apps/api/src/db/migrations/001-workout-logs.ts`: migrador con registro estático e importación desde `kysely/migration`.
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
| C1. Kysely conectado | | |
| C2. Primera migración (dos veces, revertir, reaplicar) | | |
| C3. Fallo rápido al arrancar | | |
| C4. `/health` y `/ready` sin cambios | | |
| C5. Postgres real en CI, sin omisiones | | Tiempo añadido al CI: |
| C6. Arranques simultáneos | | |
| C7. Migración rota en Render | | |
| C8. Compatibilidad hacia atrás | | |
| C9. Migrar con la cadena pooled de Neon | | |
