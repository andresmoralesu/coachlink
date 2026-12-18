# Spec 004: Correcciones y conflictos de sincronización (fase 2)

**Estado:** verificada
**Fecha:** 2026-12-09
**Depende de:** spec 003 (API de sincronización), ADR-0007 (acceso a datos)

## Problema y objetivo

La spec 003 hizo el `POST` idempotente con `UNIQUE(client_id, device_op_id)`, pero dejó dos huecos que ella misma registró:

1. **Mismo `deviceOpId` con contenido distinto.** Hoy el servidor conserva la primera versión y responde `duplicate` sin comparar, así que el cliente cree que su cambio se guardó cuando se descartó en silencio (decidido el 2026-12-07 como límite conocido de la 003).
2. **No hay forma de corregir un registro.** Los registros son solo de inserción y `deleted_at` es siempre `null`. La 003 dejó anotado que las correcciones serían filas nuevas que referencian a la original por `deviceOpId`.

Esta spec resuelve los dos huecos, y lo hace con dos mecanismos que se complementan, no que compiten: el **409** es la guardia que impide perder datos en silencio, y la **corrección** es el camino legítimo para cambiar un registro.

1. `POST /clients/:clientId/logs`: detectar el conflicto y responder 409 sin guardar nada del lote; aceptar operaciones que corrigen a otra.
2. `GET /clients/:clientId/changes`: devolver la referencia de corrección en cada cambio.

Incluye una migración aditiva (003): una columna nullable y sus restricciones.

## Fuera de alcance

- **Autenticación y autorización.** Sigue vigente lo de la 003: requisito previo de cualquier despliegue con usuarios reales. Actualización (2026-12-17): cumplido por la spec 005-autenticacion-y-autorizacion.md.
- **Borrados.** `deleted_at` sigue sin escribirse y la lectura lo sigue devolviendo siempre `null`. Un borrado como tipo de corrección (tombstone) se decide en una spec posterior.
- **La "vista efectiva"** (qué corrección vale cuando hay varias): la resuelve el cliente a partir de `syncSeq`. El servidor solo guarda y entrega.
- **El cliente:** la cola offline y su reacción a un 409. Esta spec solo documenta lo que el cliente debe hacer (C17).
- **Unificar los formatos de error** que coexisten (hallazgo 7 de la 003) y **retirar el índice `workout_logs_sync_idx`**. Siguen pendientes por separado.
- Límite de tasa (rate limiting).

## Criterios de aceptación

Cada criterio indica cómo se verifica.

**Conflicto**

- **C1. El duplicado idéntico sigue siendo duplicado.** Mismo `deviceOpId` y mismo contenido responde 200 con `status: duplicate` y los mismos `id` y `syncSeq`, sin filas nuevas. Verificación: los tests de la 003 pasan sin cambios, y se añade un caso con una operación que lleva `correctsDeviceOpId` (reintento idéntico).
- **C2. El conflicto responde 409.** Mismo `deviceOpId` en el mismo cliente con contenido distinto responde 409 con `{ error: "device_op_conflict", conflicts: [...] }`, y la fila original queda intacta. Verificación: test que comprueba el estado, el cuerpo y, con un `SELECT`, que la fila no cambió.
- **C3. Atomicidad.** Un lote con una operación nueva y otra en conflicto responde 409 y la nueva **no** se guarda. Verificación: conteo de filas antes y después.
- **C4. Todos los conflictos, en el orden del lote.** Un lote con dos conflictos devuelve ambos en `conflicts`, en el orden del lote. Cada elemento lleva `deviceOpId`, `fields` (los campos que difieren), `stored` y `received`. Verificación: test de integración y test de contrato del cuerpo.
- **C5. Conflicto dentro del mismo lote.** Un `deviceOpId` repetido dentro del lote con contenido distinto responde 409, donde `stored` es la primera aparición. Con contenido igual sigue siendo `duplicate` desde la segunda aparición (C4 de la 003). Verificación: tests de ambos casos.
- **C6. La comparación es sobre valores normalizados.** El mismo `performedAt` escrito de otra forma (`Z` frente a `+00:00`, con y sin milisegundos, otro desfase horario con el mismo instante) y el mismo `weightKg` leído de `numeric(6,2)` dan `duplicate`, no conflicto. Verificación: tests con esas variantes y el barrido de pesos de C9 de la 003. La comparación vive en un solo punto.
- **C7. Concurrencia.** Dos peticiones simultáneas con el mismo `deviceOpId` y contenido distinto: una se guarda y la otra recibe 409; nunca hay dos filas. Verificación: test con conexiones separadas, en el estilo de `sync-order.test.ts`.

**Correcciones**

- **C8. Corrección válida.** Una operación con `correctsDeviceOpId` que apunta a una operación existente del mismo cliente se guarda como fila nueva (`applied`) con `corrects_device_op_id`, y la original no cambia. Verificación: test de integración con `SELECT` de ambas filas.
- **C9. Referencia inválida.** Un `correctsDeviceOpId` inexistente, de otro cliente o igual al propio `deviceOpId` responde 400 `invalid_request` y no persiste nada del lote. Verificación: un test por cada caso.
- **C10. Original y corrección en el mismo lote.** Si la original aparece antes que su corrección, ambas se guardan; si la corrección aparece antes, responde 400. Verificación: tests de ambos órdenes.
- **C11. Los reintentos no revierten nada.** Reenviar la operación original después de su corrección responde `duplicate` y la corrección sigue siendo la última; reenviar la corrección también responde `duplicate`. Es la razón de ser de la decisión D1. Verificación: test de integración con el orden original, corrección, original, corrección.
- **C12. Lectura.** Cada cambio de `GET /changes` incluye `correctsDeviceOpId` (`string | null`), con el mismo orden por `syncSeq` y la misma paginación. Verificación: ampliar los tests de forma y de paginación, y el contrato.

**Datos**

- **C13. La migración 003 es aditiva.** Añade `corrects_device_op_id` (uuid, nullable), una clave foránea compuesta y un `CHECK`, y no elimina ni modifica nada existente. Verificación: un test aplica 002, inserta filas, aplica 003 y comprueba que las filas siguen intactas con `corrects_device_op_id` nulo; revertir la 003 la deja como estaba.
- **C14. Compatibilidad hacia atrás.** El `INSERT` de la versión actual del código, que no conoce la columna nueva, sigue funcionando contra el esquema nuevo. Verificación: un test aplica 003 y ejecuta el insert tal como lo escribía la versión anterior.

**Operación**

- **C15. Producción.** Al desplegar, la migración 003 se aplica al arrancar y `kysely_migration` en Neon muestra `003`. Contra el servicio real, con un `clientId` de prueba, se comprueba un 409 real y una corrección real seguida de un `GET`. El CI y el Smoke siguen en verde. Al cerrar, las filas de prueba se limpian con un borrado acordado antes.
- **C16. Regresión.** La suite completa de la 003, incluidas la prueba de orden y la de estrés, pasa sin modificar. Verificación: `pnpm check` y CI.
- **C17. El contrato con el cliente consta por escrito.** El README describe el 409 (qué significa, qué contiene) y el flujo que debe seguir el cliente: convertir cada operación en conflicto en una corrección con `deviceOpId` nuevo y reenviar el lote. Verificación: el texto está en el README.

## Diseño mínimo

**Decisiones y por qué.**

- **D1. Un `deviceOpId` identifica una operación, no una entidad, y una operación registrada es inmutable.** Protege la idempotencia: el reintento de una operación antigua nunca puede revertir una corrección posterior (C11).
- **D2. Conflicto es 409 atómico: no se guarda nada del lote.** El `POST` ya es una transacción. Dejar el estado del servidor sin cambios le da al cliente una recuperación simple: corrige las operaciones que chocan y reenvía.
- **D3. Una corrección es una fila nueva** con su propio `deviceOpId` y `correctsDeviceOpId`. Se mantiene el modelo de solo inserción, y el cursor de `GET` la entrega sin cambiar su lógica.
- **D4. "Mismo contenido" se decide sobre valores normalizados** (C6), para no producir conflictos falsos.
- **D5. Los borrados quedan fuera**, como límite conocido.

**Campo nuevo en cada operación del `POST`:** `correctsDeviceOpId`, uuid opcional (por defecto `null`). El resto de campos y la respuesta de éxito (200 con `results`) no cambian. El nombre sigue la convención de los campos existentes (`deviceOpId`, `performedAt`).

**Respuesta 409:**

```json
{
  "error": "device_op_conflict",
  "conflicts": [
    {
      "deviceOpId": "…",
      "fields": ["reps"],
      "stored":   { "exercise": "…", "reps": 8,  "weightKg": 80, "performedAt": "…", "correctsDeviceOpId": null },
      "received": { "exercise": "…", "reps": 10, "weightKg": 80, "performedAt": "…", "correctsDeviceOpId": null }
    }
  ]
}
```

`error` es un código estable que el cliente puede leer y `fields` le dice de un vistazo qué cambió. No lleva `message` de nivel superior para seguir la forma de los errores existentes (`{ error, ...detalle }`). El schema vive en `packages/contracts`.

**Qué se compara.** Dos operaciones tienen el mismo contenido si coinciden `exercise` (igualdad exacta tras la validación), `reps`, `weightKg` (como número, con la misma conversión de `numeric` a número que ya vive en un solo punto), `performedAt` (como instante, no como texto) y `correctsDeviceOpId` (`null` y ausente son equivalentes).

**Migración 003** (aditiva):

```sql
ALTER TABLE workout_logs ADD COLUMN IF NOT EXISTS corrects_device_op_id uuid;

ALTER TABLE workout_logs
  ADD CONSTRAINT workout_logs_corrects_fk
  FOREIGN KEY (client_id, corrects_device_op_id)
  REFERENCES workout_logs (client_id, device_op_id);

ALTER TABLE workout_logs
  ADD CONSTRAINT workout_logs_corrects_not_self
  CHECK (corrects_device_op_id IS DISTINCT FROM device_op_id);
```

La clave foránea se apoya en el `UNIQUE(client_id, device_op_id)` existente y garantiza en la base de datos que la corrección apunta a una operación real del mismo cliente. Con la columna nula no se evalúa (comportamiento por defecto de las claves foráneas compuestas), así que no afecta a las filas existentes. `down` elimina las restricciones y la columna. Los nombres y el SQL exactos se fijan con los tests de C13 y C14.

**Flujo del `POST`**, sobre el de la 003 (misma transacción y mismo lock por cliente al inicio):

1. Si la operación lleva `correctsDeviceOpId`, se comprueba con una consulta que existe para ese cliente; si no, 400 (C9, C10). La clave foránea queda como red de seguridad, no como mecanismo de error visible.
2. `INSERT ... ON CONFLICT (client_id, device_op_id) DO NOTHING RETURNING id, sync_seq`. Si no devuelve fila, se lee la existente y **se compara** con lo recibido: igual, `duplicate`; distinta, se anota en la lista de conflictos y se sigue con el resto del lote.
3. Al terminar el lote, si hay conflictos se revierte la transacción y se responde 409 con todos (C3, C4). Un lote rechazado consume números de `sync_seq` (como ya ocurre con los reintentos, hallazgo 6 de la 003): los huecos son normales.

**Flujo del `GET`.** Igual que en la 003, añadiendo `corrects_device_op_id` al `SELECT` y `correctsDeviceOpId` a cada cambio.

**Alternativas descartadas.**

- **Sobrescribir (el último gana).** Rompe la inmutabilidad: un reintento antiguo podría revertir una corrección sin que nadie lo note.
- **Tratar siempre como duplicado e ignorar el contenido nuevo** (el estado actual). El cliente cree que su cambio se guardó y se pierde en silencio.
- **200 con un resultado por operación** (`applied` / `duplicate` / `conflict`). Evita que un conflicto bloquee el lote, pero añade estados al contrato. Con un único cliente bajo nuestro control, el 409 atómico con el cuerpo detallado es más simple y se prueba mejor. Se reevalúa si aparecen lotes grandes o clientes que no controlamos.

## Riesgos y preguntas abiertas

- **Sin autenticación.** El 409 devuelve el contenido guardado (`stored`). Hoy está acotado al `clientId` de la URL, que cualquiera puede escribir, así que no abre nada que el `GET` no abra ya. Hay que revisarlo en la spec de autenticación.
- **Un conflicto bloquea todo el lote** hasta que el cliente lo corrige. Es la consecuencia aceptada de D2; el cuerpo detallado y el flujo de C17 la hacen manejable.
- **El cliente debe saber reaccionar** a un 409. Sin ese flujo, el 409 es un callejón sin salida. Queda fuera de esta API, pero consta en el README (C17).
- **Rollback.** Como con la 002, la migración es aditiva y el código anterior sigue funcionando, pero la imagen anterior no migraría una base con la 003 aplicada: el rollback desde el panel de Render no es viable y se avanza con `git revert` + PR (ADR-0004).
- **Precisión de `performedAt` (resuelta).** Postgres guarda microsegundos y JavaScript solo milisegundos. Un experimento (2026-12-09) mostró que `new Date(...)` trunca a milisegundos antes de insertar, así que lo guardado y lo recibido coinciden al normalizar. Decisión: la precisión efectiva del sistema es el milisegundo y la comparación se hace siempre en milisegundos, en ambos lados. Dos valores que difieren solo por debajo del milisegundo cuentan como el mismo contenido.
- **Corrección dentro del mismo lote (resuelta).** Permitida si la original aparece antes (C10).
- **Corrección de una corrección (resuelta).** Permitida; la cadena la resuelve el cliente. Funciona porque cualquier operación existente del cliente es una referencia válida. La cubre `sync-corrections-chain.test.ts` (cadena en pasos separados y en un solo lote, reenvío de la cadena y referencia que va después en el lote), verificada contra mutación.
- **Varias correcciones de la misma operación (resuelta).** Permitidas; la efectiva es la de mayor `syncSeq`, y es el cliente quien la calcula. Consta en el README y la cubre `sync-corrections-chain.test.ts`, verificada contra mutación. Los ciclos no pueden formarse: una referencia debe existir ya y una operación registrada no cambia.
- **Código para una referencia inválida (resuelta).** 400 `invalid_request`, con la ruta `ops.<n>.correctsDeviceOpId`, como el resto de las validaciones.

## Plan de PRs

Pequeños y con TDD (tests en rojo primero):

1. **A. Contrato (#45):** schemas Zod (`correctsDeviceOpId`, cuerpo del 409) y tests de contrato.
2. **B. Migración 003 (#46):** C13 y C14.
3. **C. Correcciones (#47):** persistencia, validación de la referencia y `GET` (C8 a C10 y C12).
4. **D. Conflicto (#48):** comparación, 409 atómico y concurrencia (C1 a C7 y C11).
5. **E. Verificación y cierre (este PR):** README (C17), producción (C15), regresión (C16) y el registro de verificación de esta spec; se actualiza además el riesgo de la 003 sobre `deviceOpId` repetido para que apunte a esta spec.

## Registro de verificación

| Criterio | Estado | Evidencia |
|---|---|---|
| C1 | Verificado | PR #48: los tests de la 003 pasan sin cambios y el reintento idéntico de una operación con `correctsDeviceOpId` responde `duplicate` (`sync-corrections.test.ts`, PR #47). Producción, 2026-12-09: reenviar la original después de su corrección devolvió `duplicate` con el mismo `id` y `syncSeq`. |
| C2 | Verificado | PR #48: `sync-conflicts.test.ts` (409 con el cuerpo detallado y la fila sin cambios; un test por cada campo que cambia; `correctsDeviceOpId` en ambos sentidos; el cuerpo cumple el contrato). Producción, 2026-12-09: 409 real con `fields: ["reps"]`, `stored.reps` 8 y `received.reps` 10. |
| C3 | Verificado | PR #48: un lote con una operación nueva y otra en conflicto no guarda nada, y las operaciones del lote rechazado se pueden enviar después como nuevas. |
| C4 | Verificado | PR #48: dos conflictos devueltos en el orden del lote con una operación nueva en medio; `fields` en el orden del contrato. PR #45: 21 tests de contrato del cuerpo del 409. |
| C5 | Verificado | PR #48: `deviceOpId` repetido en el lote con contenido distinto responde 409 con `stored` igual a la primera aparición y sin filas guardadas; con contenido igual sigue siendo `duplicate` (test de la 003). |
| C6 | Verificado | PR #48: cinco escrituras del mismo instante (`Z`, `+00:00`, con milisegundos, otro desfase, con microsegundos) dan `duplicate`; el barrido de 1203 pesos reenviado da todo `duplicate`; `sync-content.test.ts` (13 tests) cubre la normalización. La comparación vive en un solo módulo, `sync-content.ts`. |
| C7 | Verificado | PR #48: diez rondas de dos peticiones simultáneas con el mismo `deviceOpId` y contenido distinto dan siempre un 200 y un 409, con una sola fila y con `stored` igual al contenido de la ganadora; diez rondas de peticiones idénticas dan `applied` y `duplicate`. La suite se repitió 5 veces seguidas sin fallos. |
| C8 | Verificado | PR #47: `sync-corrections.test.ts` (la corrección se guarda como fila nueva con `corrects_device_op_id` y la original no cambia). |
| C9 | Verificado | PR #47: un test por caso (referencia inexistente, de otro cliente y a sí misma) con 400 y la ruta `ops.<n>.correctsDeviceOpId`, sin guardar nada del lote; la autocorrección también se comprueba en el contrato. |
| C10 | Verificado | PR #47: original y corrección en el mismo lote se guardan; la corrección antes de su original responde 400 sin guardar nada. |
| C11 | Verificado | PR #47: reenviar la original después de su corrección y reenviar la corrección dan `duplicate`. PR #48: la secuencia original, corrección, original, corrección. Producción, 2026-12-09: `duplicate` con el mismo `id` y `syncSeq`. |
| C12 | Verificado | PR #47: `sync-changes.test.ts` y `sync-changes-contract.test.ts` ampliados. Producción, 2026-12-09: el `GET` devolvió `correctsDeviceOpId: null` y el uuid de la original en la corrección. |
| C13 | Verificado | PR #46: `migration-003-corrects.test.ts` (7 tests; la migración es aditiva y su reversión la deja como estaba). Producción: `kysely_migration` en Neon muestra `003` tras el despliegue. |
| C14 | Verificado | PR #46: `migration-003-corrects.test.ts` (el insert de la versión anterior sigue funcionando contra el esquema nuevo). |
| C15 | Verificado | Producción, 2026-12-09, deploy de `211bbc6` en Render (Live), con el `clientId` de prueba `99999999-9999-4999-8999-999999999999`: `applied` (`syncSeq` 6), 409 real, corrección `applied` (`syncSeq` 8), reenvío de la original `duplicate` (`syncSeq` 6) y `GET` con las dos filas. CI y Smoke en verde. Las dos filas de prueba se borraron el 2026-12-09 con un borrado acordado antes, y la consulta posterior devolvió 0 filas. |
| C16 | Verificado | PR #48: `pnpm check` con 173 tests (los 138 anteriores más 35 nuevos); la suite de la 003, con la prueba de orden y la de estrés, pasa sin modificar. CI en verde. |
| C17 | Verificado | PR E: sección "Sincronización" del README, con el significado del 409, su cuerpo y el flujo del cliente. |

## Desviaciones y hallazgos

1. **`SyncChange.correctsDeviceOpId` se movió del PR A al PR C.** El campo es obligatorio en la respuesta del `GET`; añadirlo en el contrato sin que la ruta lo llenara habría roto los tests de lectura, así que viaja con la implementación.
2. **La autocorrección se rechaza en el contrato, la inexistencia en la ruta.** La regla "una operación no se corrige a sí misma" es del propio mensaje y no necesita la base (`superRefine` en `SyncPushRequest`); comprobar que la referencia existe exige consultar y vive en la ruta. Ambas dan 400 con la misma ruta de campo.
3. **Decisión, precisión de `performedAt`.** Resuelta con un experimento antes del PR D: milisegundos, ver Riesgos.
4. **Decisión, el peso se compara en centésimas.** Para que el ruido de coma flotante (`62.50000000000001`) no cree un conflicto falso.
5. **Decisión, `stored` y `received` van normalizados.** El instante sale en UTC con milisegundos aunque el cliente lo enviara con otro desfase.
6. **Decisión, el 400 gana sobre el 409.** Si un lote tiene una referencia de corrección inválida y además un conflicto, responde 400: la petición mal formada se rechaza antes de hablar de conflictos.
7. **Hallazgo, un 409 consume números de `sync_seq`.** En producción, el intento rechazado dejó un hueco: la corrección que le siguió tuvo `syncSeq` 8, no 7. Es el comportamiento anticipado en Datos y consistente con el hallazgo 6 de la 003.

## Pendiente tras esta spec

- Spec de autenticación y autorización, requisito previo de cualquier despliegue con usuarios reales.
- Borrados (`deleted_at`) y su modelado como corrección.
- Migración "contract" que elimina el índice `workout_logs_sync_idx`.
- Unificar el formato de los errores y pulir el mensaje del `after` inválido.
