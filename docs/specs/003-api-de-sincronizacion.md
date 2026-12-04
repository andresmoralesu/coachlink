# Spec 003: API de sincronización (fase 2)

**Estado:** aprobada el 2026-12-02
**Fecha:** 2026-12-02
**Depende de:** spec 002 (persistencia y migraciones), ADR-0007 (acceso a datos)

## Problema y objetivo

La app registra entrenamientos sin conexión. Cuando vuelve la red, el cliente necesita dos cosas: enviar al servidor lo que registró sin duplicar nada aunque reintente, y traer lo que haya cambiado desde la última vez que sincronizó.

Esta spec entrega esas dos operaciones sobre `workout_logs`:

1. `POST /clients/:clientId/logs`: insertar un lote de registros de entrenamiento, de forma idempotente.
2. `GET /clients/:clientId/changes`: leer los registros nuevos de un cliente a partir de un cursor.

Es también la primera migración aditiva real del proyecto (002): añade una columna de orden de sincronización sin romper la versión anterior del código.

## Fuera de alcance

- **Autenticación y autorización.** El servicio es público, así que cualquiera que conozca un `clientId` puede leer y escribir sus registros. Por ahora las pruebas se hacen con usuarios y datos de prueba, que no son reales (ver C11). Antes de abrir la aplicación a usuarios finales hay que escribir y cumplir una spec de autenticación y autorización que proteja sus datos; esa spec es requisito previo de cualquier despliegue con usuarios reales.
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
2. Por cada operación, en orden y una por una (no en un `INSERT` multifila, donde el orden de reparto de números no está garantizado): `INSERT ... ON CONFLICT (client_id, device_op_id) DO NOTHING RETURNING id, sync_seq`. Si no devuelve fila, se lee la existente y la operación es `duplicate`.
3. El `id` de cada fila lo genera el servidor. El identificador que conoce el cliente es `deviceOpId`.

**Flujo del `GET`.** `SELECT ... WHERE client_id = $1 AND sync_seq > $2 ORDER BY sync_seq LIMIT n + 1`. Si llegan `n + 1` filas, `hasMore` es verdadero y se descarta la sobrante.

**Los números de `sync_seq` tienen huecos** (una transacción revertida consume un número). Es normal: el cliente nunca debe asumir que son consecutivos, solo ordenados.

`sync_seq` viaja como string porque `bigint` excede lo que JavaScript representa sin perder precisión.

## Riesgos y preguntas abiertas

- **Sin autenticación en un servicio público.** Cualquiera puede leer o escribir los registros de un `clientId` que conozca. Mitigación por ahora: las pruebas se hacen con usuarios y datos de prueba, que no son reales (C11). Cuando la aplicación esté desplegada y lista para usuarios finales, hay que hacer la spec de autenticación y autorización para proteger sus datos. Hasta que esa spec esté cumplida, no se guardan datos reales.
- **Mismo `deviceOpId` con contenido distinto.** El servidor conserva la primera versión y responde `duplicate` sin comparar. Una divergencia silenciosa es posible. Alternativa: comparar y responder 409. Pendiente de decidir.
- **Formato de error.** Se reutiliza el de la API actual; si no hay uno definido, se fija en la implementación y se anota aquí.
- **Correcciones.** Se referenciarán por `deviceOpId`, que es el identificador que el cliente conoce incluso sin conexión. Se decide en la spec que las introduzca.
- **Coste del lock por cliente.** Se espera despreciable con una instancia y transacciones de milisegundos; C5 comprueba la corrección, no el rendimiento.

## Registro de verificación

| Criterio | Estado | Evidencia |
| -------- | ------ | --------- |
| C1 | Pendiente | |
| C2 | Pendiente | |
| C3 | Pendiente | |
| C4 | Pendiente | |
| C5 | Pendiente | |
| C6 | Pendiente | |
| C7 | Pendiente | |
| C8 | Pendiente | |
| C9 | Pendiente | |
| C10 | Pendiente | |
| C11 | Pendiente | |

## Desviaciones y hallazgos

_Se rellena al cerrar la spec._
