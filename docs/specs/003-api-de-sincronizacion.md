# Spec 003: API de sincronización (fase 2)

**Estado:** verificada el 2026-12-07 (aprobada el 2026-12-02)
**Fecha:** 2026-12-02
**Depende de:** spec 002 (persistencia y migraciones), ADR-0007 (acceso a datos)

## Problema y objetivo

La app registra entrenamientos sin conexión. Cuando vuelve la red, el cliente necesita dos cosas: enviar al servidor lo que registró sin duplicar nada aunque reintente, y traer lo que haya cambiado desde la última vez que sincronizó.

Esta spec entrega esas dos operaciones sobre `workout_logs`:

1. `POST /clients/:clientId/logs`: insertar un lote de registros de entrenamiento, de forma idempotente.
2. `GET /clients/:clientId/changes`: leer los registros nuevos de un cliente a partir de un cursor.

Es también la primera migración aditiva real del proyecto (002): añade una columna de orden de sincronización sin romper la versión anterior del código.

## Fuera de alcance

- **Autenticación y autorización.** El servicio es público, así que cualquiera que conozca un `clientId` puede leer y escribir sus registros. Por ahora las pruebas se hacen con usuarios y datos de prueba, que no son reales (ver C11). Antes de abrir la aplicación a usuarios finales hay que escribir y cumplir una spec de autenticación y autorización que proteja sus datos; esa spec es requisito previo de cualquier despliegue con usuarios reales. Actualización (2026-12-17): superado por la spec 005-autenticacion-y-autorizacion.md, que protege las rutas de sincronización con autenticación y autorización. Este texto se conserva como estaba en su momento.
- **Editar y borrar.** Los registros son solo de inserción. `deleted_at` existe en la tabla pero ninguna operación de esta spec lo escribe; la lectura lo devuelve (siempre `null`) para no cerrar la puerta a los borrados. Las correcciones se modelarán en una spec posterior como filas nuevas que referencian a la original.
- **Vista del entrenador** (leer varios clientes) y variaciones propuestas por IA.
- **El cliente:** la cola offline y la lógica de reintentos de la app.
- **Retirar el índice `workout_logs_sync_idx`** sobre `updated_at`. Queda sin uso tras esta spec y se elimina en una migración posterior (fase "contract"), nunca en la misma que añade lo nuevo.
- Límite de tasa (rate limiting).

## Criterios de aceptación

Cada criterio indica cómo se verifica.

**Migración**

- **C1. La migración 002 es aditiva.** Añade `sync_seq bigserial` a `workout_logs` y un índice `(client_id, sync_seq)`, y no elimina ni modifica nada existente. Verificación: un test aplica 001, inserta filas, aplica 002, y comprueba que todas las filas tienen `sync_seq` no nulo y distinto.
- **C2. Compatibilidad hacia atrás** (cierra C8 de la spec 002). El `INSERT` de la versión actual del código, que no conoce `sync_seq`, sigue funcionando contra el esquema nuevo. Verificación: un test aplica 002 y ejecuta el insert tal como lo escribía la versión anterior.

**POST: insertar registros**

- **C3. Validación y límites.** El cuerpo es `{ ops: [...] }` con entre 1 y 100 operaciones. Cada una lleva `deviceOpId` (uuid), `exercise` (texto de 1 a 100 caracteres), `reps` (entero de 1 a 1000), `weightKg` (número de 0 a 9999.99 con como máximo dos decimales) y `performedAt` (fecha ISO 8601 con zona horaria). `clientId` en la ruta debe ser un uuid. Si cualquier operación es inválida, responde 400 y no persiste ninguna del lote. Verificación: tests con un lote de una operación válida y otra inválida (cero filas insertadas), con 0 y con 101 operaciones, y con `clientId` mal formado.
- **C4. Idempotencia y forma de la respuesta.** Responde 200 con `{ results: [...] }`, un elemento por operación y en el mismo orden, cada uno con `deviceOpId`, `status` (`applied` o `duplicate`), `id` y `syncSeq` (string). Repetir el mismo lote devuelve todo `duplicate` con los mismos `id` y `syncSeq`, y el número de filas no cambia. Un `deviceOpId` repetido dentro del mismo lote cuenta como `duplicate` desde su segunda aparición. Verificación: tests de ambos casos.
- **C5. Orden bajo concurrencia.** Para un mismo cliente, el orden de `sync_seq` coincide con el orden de commit, de modo que un lector que avanza su cursor nunca se salta una fila. Verificación: un test lanza 20 escritores concurrentes con conexiones separadas para el mismo cliente mientras un lector consulta en bucle con su último cursor; al terminar, la unión de lo que vio el lector es exactamente el conjunto de filas insertadas, sin faltantes. Se repite 5 veces.

**GET: leer cambios**

- **C6. Forma y orden.** `GET /clients/:clientId/changes?after=<cursor>&limit=<n>` con `after` por defecto `"0"` y `limit` de 1 a 200 (por defecto 100). Responde `{ changes, nextCursor, hasMore }`, con `changes` ordenado por `sync_seq` ascendente y solo del cliente pedido. Cada cambio incluye `id`, `deviceOpId`, `exercise`, `reps`, `weightKg` (número), `performedAt` y `updatedAt` (ISO 8601 en UTC), `deletedAt` (`null`) y `syncSeq` (string). `nextCursor` es el `syncSeq` del último cambio devuelto, o el `after` recibido si la página está vacía.
- **C7. Paginación completa y aislamiento.** Recorrer todas las páginas con `limit` pequeño (por ejemplo 3 sobre 10 filas) devuelve cada fila exactamente una vez, sin duplicados ni huecos, y nunca aparecen filas de otro cliente. Verificación: test con dos clientes intercalados.
- **C8. Cursor inválido.** Un `after` que no sea un entero no negativo, o que exceda el máximo de `bigint`, responde 400. Verificación: tests con `abc`, `-1`, `1.5` y un valor mayor que 9223372036854775807.

**Datos**

- **C9. El peso no pierde precisión.** Lo escrito es lo leído para todos los múltiplos de 0.25 de 0 a 300, y para `0.01` y `9999.99`. Se rechazan `62.555`, `-1`, `10000` y un string como `"62.5"`. La conversión de `numeric(6,2)` a número vive en un solo punto, el límite entre base de datos y API.

**Operación**

- **C10. Producción.** Al desplegar, la migración 002 se aplica al arrancar, `kysely_migration` en Neon muestra `002`, el fail-fast sigue funcionando y un `POST` seguido de un `GET` contra el servicio real con un `clientId` de prueba devuelve lo esperado. El CI sigue pasando, incluida la comprobación de la imagen contra una base de datos nueva.
- **C11. El límite de autenticación consta por escrito.** El README indica que la API no tiene autenticación y que solo debe contener datos de prueba. Verificación: la frase está en el README.

## Diseño mínimo

**Migración 002** (aditiva):

```sql
ALTER TABLE workout_logs ADD COLUMN IF NOT EXISTS sync_seq bigserial;
CREATE INDEX IF NOT EXISTS workout_logs_client_seq_idx
  ON workout_logs (client_id, sync_seq);
```

`down` elimina el índice y la columna. Las filas existentes reciben su `sync_seq` en orden físico, sin significado cronológico; es aceptable porque solo hay datos de prueba. Añadir una columna `bigserial` reescribe la tabla; con una tabla pequeña no importa, y con una grande habría que plantearlo distinto.

**Por qué `sync_seq` y no `updated_at`.** Un cursor por tiempo puede saltarse filas: dos transacciones concurrentes pueden confirmar en orden distinto al de sus marcas de tiempo. Una secuencia sola tiene el mismo problema, porque el número se reparte al ejecutar el `INSERT` y no al confirmar. Por eso la inserción toma un lock de asesoría por cliente al inicio de la transacción, antes de pedir el número. El lock se libera al confirmar, así que el orden de los números de ese cliente coincide con el orden de commit. Es por cliente y no global porque un hueco solo importa entre filas del mismo cliente. Si dos clientes colisionan en el hash del lock, solo se serializan sin motivo, lo cual es inofensivo.

**Flujo del `POST`**, en una sola transacción:

1. `SELECT pg_advisory_xact_lock(hashtextextended(<clientId>, 0))`.
2. Por cada operación, en orden y una por una (no en un `INSERT` multifila, donde el orden de reparto de números no está garantizado): `INSERT ... ON CONFLICT (client_id, device_op_id) DO NOTHING RETURNING id, sync_seq`. Si no devuelve fila, se lee la existente y la operación es `duplicate` (desde la spec 004 se compara además el contenido; si difiere, es un conflicto).
3. El `id` de cada fila lo genera el servidor. El identificador que conoce el cliente es `deviceOpId`.

**Flujo del `GET`.** `SELECT ... WHERE client_id = $1 AND sync_seq > $2 ORDER BY sync_seq LIMIT n + 1`. Si llegan `n + 1` filas, `hasMore` es verdadero y se descarta la sobrante.

**Los números de `sync_seq` tienen huecos** (una transacción revertida consume un número). Es normal: el cliente nunca debe asumir que son consecutivos, solo ordenados.

`sync_seq` viaja como string porque `bigint` excede lo que JavaScript representa sin perder precisión.

## Riesgos y preguntas abiertas

- **Sin autenticación en un servicio público.** Cualquiera puede leer o escribir los registros de un `clientId` que conozca. Mitigación por ahora: las pruebas se hacen con usuarios y datos de prueba, que no son reales (C11). Cuando la aplicación esté desplegada y lista para usuarios finales, hay que hacer la spec de autenticación y autorización para proteger sus datos. Hasta que esa spec esté cumplida, no se guardan datos reales.
- **Mismo `deviceOpId` con contenido distinto.** Resuelto por la spec 004 (2026-12-09): el servidor compara el contenido y responde 409 `device_op_conflict` sin guardar nada del lote; el cambio legítimo se hace con una corrección (fila nueva). Hasta entonces, la primera versión se conservaba sin avisar.
- **Formato de error.** Resuelto en la implementación: la validación responde `{ "error": "invalid_request", "issues": [{ "path", "message" }] }` y los fallos internos `{ "error": "internal_error" }`, sin filtrar detalles. Ver en las desviaciones los formatos que coexisten.
- **Correcciones.** Se referenciarán por `deviceOpId`, que es el identificador que el cliente conoce incluso sin conexión. Se decide en la spec que las introduzca.
- **Coste del lock por cliente.** Se espera despreciable con una instancia y transacciones de milisegundos; C5 comprueba la corrección, no el rendimiento.

## Registro de verificación

Verificada el 2026-12-07. "Producción" indica una comprobación manual contra el servicio real (`coachlink-api.onrender.com`) con el `clientId` de prueba `99999999-9999-4999-8999-999999999999`.

| Criterio | Estado | Evidencia |
| -------- | ------ | --------- |
| C1 | Verificado | PR #37 (`e938f8e`): `migration-002-sync-seq.test.ts` ("da un sync_seq distinto a las filas que ya existían"; revertir la 002 quita columna e índice sin tocar datos). Aplicada en Neon (rama `coachlink`) el 2026-12-04: `kysely_migration` muestra `002`. |
| C2 | Verificado | PR #37: test "el INSERT con las columnas de la 001 sigue funcionando y recibe sync_seq". |
| C3 | Verificado | PR #38 (`fa5bc61`): `sync-contract.test.ts` (22 tests: lote vacío, 101 operaciones, `deviceOpId` no uuid, ejercicio vacío o de 101 caracteres, `reps` en 0, 1001 o decimales, peso negativo, de 10000 o como texto, fechas sin zona horaria) y `sync-push-validation.test.ts` (400 sin tocar la base de datos, 101 operaciones, `clientId` no uuid, campo que falló). Producción, 2026-12-04: un `deviceOpId` mal formado respondió 400. |
| C4 | Verificado | PR #38: `sync-push.test.ts` (applied en el mismo orden; repetir el lote devuelve `duplicate` con los mismos `id` y `syncSeq` sin añadir filas; lote mixto; `deviceOpId` repetido dentro del lote; mismo id en otro cliente). Producción, 2026-12-04: `applied` y después `duplicate`, una sola fila en Neon; tras desplegar el lock (#39), un reintento devolvió `duplicate` con `syncSeq` `1`. |
| C5 | Verificado | PR #39 (`31601ff`) y #40 (`1efc891`): `sync-order.test.ts` (premisa medida: sin lock una fila confirmada tarde queda por detrás del cursor; la ruta espera el lock del cliente; el lock es por cliente) y `sync-stress.test.ts` (20 escritores con lotes de 20 y un lector que recorre el GET con el cursor ve las 2000 filas, una vez cada una). Contra mutación: sin el lock, 5 de 5 corridas fallan (1972 a 1999 de 2000 filas); con el lock, 5 de 5 pasan. Ver desviación 1. |
| C6 | Verificado | PR #40 y PR #41 (`4943e23`): `sync-changes.test.ts` (forma completa con `updatedAt`, orden por `syncSeq` y no por `performedAt`) y `sync-changes-contract.test.ts`. Producción, 2026-12-07: JSON crudo con `syncSeq` como string, `weightKg` como número, fechas en UTC, `updatedAt` y `deletedAt` nulo. Ver desviación 2. |
| C7 | Verificado | PR #40: recorrido por páginas sin perder ni repetir, exactamente `limit` filas da `hasMore` falso, sin filas `nextCursor` conserva el `after`, no aparecen filas de otro cliente. Producción, 2026-12-07: `limit=2` da las páginas con `syncSeq` 1 y 4 (`hasMore` verdadero) y después 5 (`hasMore` falso). Ver desviación 4. |
| C8 | Verificado | PR #40: 400 con `after` `abc`, `-1` y mayor que el máximo de `bigint`, `limit` 0 y 201, y `clientId` no uuid; el contrato cubre además `1.5`, `01` y `" 5"`. Producción, 2026-12-07: `?after=abc` y `?limit=201` responden 400 con `invalid_request`. |
| C9 | Verificado | PR #38, #40 y #41: el contrato acepta todo peso con dos decimales de 0 a 300 kg y los extremos 0.01 y 9999.99, y rechaza 62.555, 62.501, 0.005, 0.001, -1, 10000 y texto; `sync-changes.test.ts` escribe y lee de vuelta, contra la base de datos, los múltiplos de 0.25 de 0 a 300 más 0.01 y 9999.99 (1203 pesos) y comprueba que son idénticos. La conversión de `numeric` a número está en un solo punto, la ruta GET. Producción: 62.5 y 60 llegan como números. Ver desviación 3. |
| C10 | Verificado | PR #37: la 002 se aplica al arrancar en Render y `kysely_migration` en Neon muestra `002`. Despliegues posteriores (#38 a #41) sin migraciones pendientes (`"applied":[]` y "migraciones al día"). POST y GET reales con el `clientId` de prueba (ver C4 y C6). CI y Smoke en verde en cada PR. El fail-fast no se volvió a provocar en producción: lo cubre `run-migrations.test.ts` en CI. |
| C11 | Verificado | PR #38: el README incluye en "Límites conocidos" que la API no tiene autenticación y que solo debe contener datos de prueba. |

## Desviaciones y hallazgos

1. **C5, cómo se verificó.** La spec pedía 20 escritores con conexiones separadas y repetir 5 veces. Se verificó con tres pruebas deterministas que fuerzan el entrelazado a mano (una prueba probabilística puede pasar por azar sin el lock) y con una prueba de estrés de 20 escritores con lotes de 20 que usa el pool de la propia API y el GET como lector. La primera versión del estrés, con una operación por petición y 200 filas, casi no detectaba el problema sin el lock (como mucho 1 corrida de 5); con lotes de 20 y 2000 filas, 5 de 5. Las 5 repeticiones se hicieron a mano en la comprobación contra mutación; en CI corre una vez.
2. **C6, `updatedAt` omitido.** El contrato inicial de la respuesta se escribió sin `updatedAt` y los tests se basaron en él, así que nada lo detectó hasta comparar cada criterio con los tests reales antes de cerrar. Se corrigió en el PR #41. Lección: derivar el contrato del texto del criterio y no de un resumen.
3. **C9, ida y vuelta.** Había un barrido del esquema de validación, pero no el de lectura y escritura contra la base de datos que pide el criterio. Se añadió en el PR #41; ya se cumplía, solo faltaba la evidencia.
4. **C7, cobertura.** La paginación se probó con 5 filas y `limit` 2 (la spec decía 10 y 3), y el aislamiento entre clientes va en un test aparte, no con los dos clientes intercalados en el recorrido.
5. **Hallazgo, el rollback no es viable.** La imagen anterior (solo la 001) se niega a migrar una base con la 002 aplicada: el migrador exige que toda migración ya ejecutada exista en el código. Una vez aplicada la 002, volver desde el panel de Render a una versión previa no funciona; se avanza hacia adelante. Test: "la imagen anterior (solo 001) no migra contra una base con la 002 ya aplicada". Anotado en el runbook del ADR-0004.
6. **Hallazgo, huecos en `sync_seq`.** Los reintentos `duplicate` consumen números de la secuencia (`ON CONFLICT DO NOTHING` pide el número antes de descubrir el conflicto). En producción, los números 2 y 3 quedaron sin fila tras dos reintentos. Es el comportamiento esperado de la spec.
7. **Hallazgo, formato de error.** Coexisten tres formas: `invalid_request` con `issues` en la validación, `internal_error` en los fallos internos y el formato nativo de Fastify para un JSON malformado. Además, el mensaje de un `after` inválido expone la expresión regular interna. Unificar la convención y pulir los mensajes queda pendiente.
8. **Hallazgo operativo, CI.** Duración observada de `verify` entre 40 s y 1 m 10 s. El 2026-12-02 una incidencia de GitHub Actions dejó el PR #36 sin checks durante dos días; se resolvió cerrando y reabriendo el PR.

## Pendiente tras esta spec

- Spec 004 (hecha, 2026-12-09): correcciones como filas nuevas que referencian el `deviceOpId`, y 409 atómico para un `deviceOpId` repetido con contenido distinto.
- Migración "contract" que elimina el índice `workout_logs_sync_idx` sobre `updated_at`.
- Spec de autenticación y autorización, requisito previo de cualquier despliegue con usuarios reales.
- Limpiar las 3 filas de prueba del cliente `99999999-9999-4999-8999-999999999999` en Neon, con un borrado acordado antes.
