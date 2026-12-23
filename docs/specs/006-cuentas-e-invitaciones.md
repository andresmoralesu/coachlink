# Spec 006: Cuentas, perfiles e invitaciones

**Estado:** implementada y verificada (2026-12-23)
**Fecha:** 2026-12-18
**Depende de:** spec 005 (autenticación y autorización), spec 003 (API de sincronización)

## Problema

Desde la spec 005 toda ruta exige un token, y los permisos salen de nuestras tablas. Pero esas tablas todavía se llenan a mano: una cuenta recién creada en Neon Auth no tiene perfil y recibe 403 en todo. Esta spec crea el camino para que una cuenta se convierta en entrenador, para que un entrenador dé de alta a un cliente (y le emita otra invitación si la primera se pierde o caduca), y para que ese cliente enlace su cuenta con el registro que su entrenador creó.

## Alcance

Solo la API: una migración aditiva, endpoints, ampliación de la matriz de permisos y tests. La aplicación cliente (pantallas de registro e invitación) va en otra spec.

## Fuera de alcance

- **Listado de clientes del entrenador** y cualquier vista del entrenador: spec propia.
- **Revocar o reasignar un vínculo** desde la API. Cambiarlo en la base ya surte efecto al instante (spec 005, C15).
- **Envío de la invitación** por correo o mensaje: el entrenador recibe el código y se lo entrega por su cuenta.
- **Verificación de correo, recuperación de contraseña y registro abierto** en Neon Auth: siguen como están (spec 005).
- **Limpieza de los datos de prueba de producción** creados para la spec 005: se hace al cerrar esta spec, con acuerdo explícito en ese momento.

## Criterios de éxito

Todos los criterios con base de datos se prueban contra Postgres real.

- **C1. Una cuenta sin perfil puede hacerse entrenador.** `POST /trainers` con un token válido de una cuenta sin perfil crea el entrenador con `auth_user_id` igual al `sub` y responde 201 con su `trainerId`. Verificación: test que comprueba la respuesta y la fila.
- **C2. Hacerse entrenador es idempotente.** Repetir `POST /trainers` con la misma cuenta responde 200 con el mismo `trainerId` y no crea otra fila. Verificación: test que cuenta filas antes y después.
- **C3. Un cliente no puede hacerse entrenador.** `POST /trainers` de una cuenta que ya es cliente responde 409 `{ "error": "already_has_profile" }` y no escribe nada. Verificación: test con el estado antes y después.
- **C4. El entrenador da de alta a un cliente.** `POST /clients` con `{ "name": ..., "email": ... }` de un entrenador (`name` de 1 a 80 caracteres; `email` opcional, con formato válido, se guarda en minúsculas y no es único) crea el cliente vinculado a él, sin cuenta, y una invitación válida durante 7 días. Responde 201 con `clientId` y el `code`, que solo se devuelve en esa respuesta. Verificación: test de la respuesta y de las filas.
- **C5. Solo el entrenador da de alta clientes.** `POST /clients` de un cliente o de una cuenta sin perfil responde 403 `forbidden` y no escribe nada. Verificación: test por cada caso.
- **C6. El código no se guarda en claro.** La base guarda únicamente un hash del código, y el código tiene al menos 128 bits de entropía. Verificación: test que busca el código devuelto en las columnas de la tabla y comprueba su longitud y alfabeto.
- **C7. Una cuenta sin perfil canjea una invitación válida.** `POST /invitations/redeem` con `{ "code": ... }` enlaza el `sub` al cliente (`clients.auth_user_id`), marca la invitación como usada y responde 200 con `clientId`. Verificación: test de la respuesta y de las filas, y de que después la cuenta puede leer sus cambios con la ruta de sincronización.
- **C8. Canjear es idempotente para la misma cuenta.** Repetir el canje con el mismo código y la misma cuenta responde 200 con el mismo `clientId`. Verificación: test.
- **C9. Cada código inservible tiene su respuesta.** `POST /invitations/redeem` responde 400 `invalid_code` si el código está mal formado, 404 `invitation_not_found` si no existe, 410 `invitation_expired` si caducó y 409 `invitation_already_used` si lo usó otra cuenta; en ninguno se escribe nada. Verificación: un test por caso, con el estado de la base antes y después.
- **C10. Una cuenta con perfil no canjea.** Un entrenador, o un cliente que ya tiene cuenta enlazada, responde 409 `already_has_profile` y el código sigue sin usarse. Verificación: test.
- **C11. Un perfil por cuenta, aunque las peticiones sean simultáneas.** Una cuenta que lanza a la vez "hacerse entrenador" y "canjear invitación" termina con exactamente un perfil, nunca ambos. Verificación: test concurrente repetido muchas veces; se prueba también con una mutación que quita el bloqueo.
- **C12. Dos cuentas no canjean el mismo código.** Dos cuentas que canjean a la vez el mismo código: una gana (200) y la otra recibe 409 `invitation_already_used`; el cliente queda enlazado a una sola. Verificación: test concurrente.
- **C13. El entrenador emite otra invitación.** `POST /clients/:clientId/invitations` del entrenador de ese cliente, mientras el cliente no tenga cuenta enlazada, crea una invitación nueva válida 7 días, borra las pendientes anteriores del cliente y responde 201 con el `code` nuevo. Verificación: test de la respuesta, de las filas, y de que el código viejo ahora responde 404 `invitation_not_found`.
- **C14. Solo el entrenador de ese cliente reemite, y solo si falta enlazar.** Otro entrenador, el propio cliente o una cuenta sin perfil reciben 403 `forbidden`; si el cliente ya tiene cuenta enlazada, el entrenador recibe 409 `client_already_linked`; en ninguno se escribe nada. Verificación: test por cada caso.
- **C15. La cuenta sabe quién es.** `GET /me` responde `{ "role": "trainer", "trainerId": ... }`, `{ "role": "client", "clientId": ... }` o 404 `{ "error": "no_profile" }`. Verificación: test de los tres casos.
- **C16. Ninguna ruta nueva queda sin proteger.** Las rutas nuevas responden 401 sin token y no son públicas; el test de C6 de la spec 005 las recorre sin cambios. Verificación: ese test sigue en verde con las rutas nuevas, y falla si se registra una fuera de la guardia.
- **C17. Los límites constan por escrito.** El README describe los endpoints nuevos, los códigos de respuesta y qué hace el cliente en cada uno, y retira el límite «sin cuentas ni invitaciones». Verificación: está en el README.
- **C18. Funciona en producción.** Con cuentas reales de Neon Auth: hacerse entrenador, dar de alta un cliente, canjear con otra cuenta, y leer y escribir registros con la ruta de sincronización. Verificación: registro de la ejecución en esta spec.

## Decisiones

- **D1. Autoservicio para entrenadores.** Cualquier cuenta autenticada puede hacerse entrenador. El riesgo es bajo: un entrenador solo lee a sus propios clientes, y no tiene ninguno hasta que da de alta a uno. Si aparece abuso, se cambia a lista de permitidos sin tocar el resto.
- **D2. Invitación con código de un solo uso, no por correo.** El vínculo por correo exigiría correos verificados y hoy la verificación está apagada, así que cualquiera podría reclamar un cliente ajeno. El código no depende de eso.
- **D3. Código aleatorio largo, guardado con hash.** Con 128 bits o más no hace falta limitar intentos para que adivinarlo sea inviable. Un hash rápido (SHA-256) basta porque no es una contraseña elegida por una persona. Si se filtra la base, los códigos no sirven.
- **D4. Un solo perfil por cuenta, garantizado en la base.** Las dos tablas son separadas, así que ninguna restricción impide un perfil doble. Toda operación que crea un perfil toma, dentro de su transacción, un bloqueo asesor por `sub`; la segunda espera y ve el perfil que ya existe.
- **D5. Canje atómico.** El canje usa un solo `UPDATE` condicionado (`auth_user_id IS NULL` y la invitación sin usar ni caducada) dentro de la transacción. Quien pierde la carrera recibe 409 `invitation_already_used`.
- **D6. Una respuesta por cada código inservible.** Con 128 bits de entropía nadie adivina un código, así que distinguir «no existe», «caducó» y «ya se usó» solo se lo cuenta a quien ya tiene uno, y le dice qué hacer (por ejemplo, pedir otro). El orden de comprobación es: formato, perfil de la cuenta, existencia, caducidad, uso.
- **D7. Permisos por acción, como en la 005.** Se añaden a la matriz las acciones de crear entrenador, crear cliente, canjear y reemitir. La decisión sigue siendo una función pura que se prueba aparte. La reemisión cuelga de `/clients/:clientId`, pero la guardia actual traduce ahí POST a «registrar registros», que es de clientes; por eso las rutas nuevas llevan la guardia de identidad (solo token) y cada una autoriza con su propia acción.
- **D8. Los reintentos son seguros.** Crear entrenador y canjear son idempotentes para la misma cuenta, porque el móvil reintenta tras cortes de red.
- **D9. Una sola invitación vigente por cliente.** Emitir una nueva borra las pendientes, para que un código antiguo filtrado no siga sirviendo.
- **D10. El correo del cliente es una referencia del entrenador.** No se usa para enlazar ni para autenticar (D2). Solo lo ve el entrenador del cliente.

## Riesgos y preguntas abiertas

- **Registro abierto más autoservicio.** Cualquiera puede crear cuenta y hacerse entrenador. Hoy no consigue nada que no sea suyo. Hay que revisarlo cuando existan datos reales y límites de uso.
- **Código perdido.** El código solo se muestra al crearlo; si se pierde, el entrenador emite otro (C13).
- **Datos personales.** El correo del cliente es un dato personal. Se guarda solo si el entrenador lo da, y nunca se devuelve a nadie más que a su entrenador.
- **Restricciones únicas.** Hay que comprobar si `auth_user_id` ya es único en `trainers` y en `clients`; si no, la migración las crea.

## Plan de PRs

1. **A. Migración aditiva:** tabla `invitations`, columnas `name` y `email` en `clients`, restricciones únicas necesarias.
2. **B. Matriz de permisos:** acciones nuevas en la función pura, con tests y mutaciones.
3. **C. Operaciones de base de datos:** crear entrenador, crear cliente con invitación, reemitir, canjear, con bloqueo asesor; tests con Postgres real, incluidos los concurrentes (C11 y C12).
4. **D. Rutas:** `POST /trainers`, `POST /clients`, `POST /invitations/redeem`, `GET /me`, con la guardia de identidad y sin la de `clientId`; C6 de la 005 en verde.
5. **E. Reemisión:** `POST /clients/:clientId/invitations` con su acción de autorización (C13 y C14).
6. **F. Verificación y cierre:** producción (C18), README, registro de verificación y limpieza de los datos de prueba, con acuerdo explícito.

## Registro de verificación

| Criterio | Estado | Evidencia |
|---|---|---|
| C1, C2, C3 | Verificado | `cuentas-routes.test.ts` (PR #67): respuesta y filas, conteo de filas antes y después, y estado intacto en el 409. Las operaciones de base de datos, en `cuentas-db.test.ts` (PR #65) y la matriz, en `authorization-cuentas.test.ts` (PR #64). |
| C4, C5 | Verificado | `cuentas-routes.test.ts` (PR #67): respuesta, filas, correo en minúsculas, recorte del nombre y un caso por cada cuenta que no puede (cliente, sin perfil). Mutaciones en las rutas, todas muertas salvo las equivalentes de abajo. |
| C6 | Verificado | `invitaciones.test.ts` (código de 256 bits en base64url, 43 caracteres sin relleno; el hash es SHA-256 y no contiene el código), `cuentas-db.test.ts` (la fila guarda el hash y nunca el código) y la restricción de formato de la migración 005 (`migration-005-invitaciones.test.ts`, PR #63). |
| C7, C8 | Verificado | `canje-db.test.ts` (PR #66) y rutas (PR #67): enlace, invitación usada, repetición idempotente y lectura posterior con la ruta de sincronización. |
| C9, C10 | Verificado | Un test por código inservible con el estado antes y después, y por cada cuenta con perfil; el orden de comprobación de D6 queda fijado por tests. |
| C11, C12 | Verificado | Tests concurrentes en `cuentas-db.test.ts` (PR #65) y `canje-db.test.ts` (PR #66), con `Promise.all` y repetidos. La mutación que quita el bloqueo se probó en esos PR. |
| C13, C14 | Verificado | `cuentas-routes.test.ts` (PR #68): 14 tests de la reemisión, con el estado antes y después y la comprobación de que el código viejo responde 404. 7 mutaciones, todas muertas (incluida la que quita la comprobación previa: lo detecta el test del bloqueo de fila). |
| C15 | Verificado | Tests de los tres casos de `GET /me` y del perfil ambiguo (PR #67). 6 mutaciones, todas muertas. |
| C16 | Verificado | `sync-auth-cobertura.test.ts`: recorre las rutas reales y exige 401 sin token. Para ello hubo que arreglar su lectura del árbol de rutas (ver Desviaciones); la lista de rutas protegidas incluye las cinco nuevas. En producción, el paso 1 de C18 recibe 401 sin token. |
| C17 | Verificado | La sección «Cuentas e invitaciones» del README describe las cinco rutas, cada respuesta y qué hace el cliente en cada una; el límite «sin cuentas ni invitaciones» se retiró. |
| C18 | Verificado | 2026-12-23, contra `https://coachlink-api.onrender.com` (versión `37f1906`) con dos cuentas nuevas de Neon Auth: 20 de 20 pasos correctos. Sin token 401; hacerse entrenador 201 y repetirlo 200; `GET /me` del entrenador 200 y de una cuenta sin perfil 404; cuenta sin perfil no da de alta clientes 403; alta de cliente 201; código mal formado 400; reemisión 201 y código viejo 404; otro no reemite 403; canje con la otra cuenta 200 y repetido 200; un cliente no se hace entrenador 409; `GET /me` del cliente 200; reemitir con el cliente enlazado 409 `client_already_linked` y el propio cliente 403; el cliente escribe un registro (`applied`) y su entrenador lo lee; el entrenador no escribe 403. |

La ejecución de C18 creó en producción: las cuentas `prueba-006-aa64ef-entrenador@example.com` y `prueba-006-aa64ef-cliente@example.com`, el entrenador `446c09ea-8351-41b1-8e9f-4e0424983403`, el cliente `52c59914-138f-4ac6-a0e5-2c2b5768ca6e` y un registro (`deviceOpId` `5b838c15-5ca7-4476-88e3-e4756a2eacdf`). El guion de verificación no forma parte del repositorio y no borra nada.

**Datos de prueba en producción.** Siguen allí, junto con los de la spec 005 y el dominio de confianza `https://coachlink-api.onrender.com`, hasta que se acuerde expresamente su limpieza. La spec 005 prometía borrarlos al cerrar esta; queda pendiente por esa decisión.

## Desviaciones y hallazgos

- **El PR C se partió en dos** (C1: operaciones del entrenador y del cliente nuevo; C2: el canje), por tamaño.
- **El orden de bloqueo es cuenta, cliente, invitación.** La invitación no se bloquea con `FOR UPDATE`: era redundante con el bloqueo del cliente y abría un interbloqueo con la reemisión. D5 (`UPDATE` condicionado) se cumple, pero la exclusión la dan esos bloqueos.
- **D7 se aplicó a medias.** La reemisión usa la acción de la matriz como comprobación previa y luego la operación vuelve a comprobar al dueño con el cliente bloqueado. El canje no pasa por la matriz: un 403 previo cambiaría las respuestas de D6.
- **C16 decía «sin cambios» y no fue exacto.** El test de la 005 usaba `printRoutes`, que imprime los hijos relativos a su padre; las rutas nuevas, que cuelgan de un plugin, salían sin prefijo y daban 404 en lugar de 401. Se arregló leyendo el árbol por profundidad (`rutasDelArbol`) y se actualizó la lista de rutas protegidas.
- **`GET /me` con perfil ambiguo responde 403 `forbidden`**, no 404: una cuenta que figura como entrenador y cliente no debería existir y no se adivina cuál es.
- **El canje con cuerpo mal formado responde 400 `invalid_request`**; `invalid_code` queda para un texto que llega pero no tiene el formato.
- **Validación en dos capas.** Nombre recortado y de 1 a 80 caracteres, correo de hasta 254 caracteres con formato válido, todo en el contrato. En la base solo hay restricciones de longitud del nombre y de minúsculas del correo, como segunda barrera; el formato del correo no se comprueba allí.
- **Reemisión: ids y clientes ajenos.** Un `clientId` que no es uuid responde 403, no 400, y un cliente ajeno que ya está enlazado responde 403, no 409, para no revelar qué clientes existen ni su estado. La comprobación previa antes de la operación bloqueante es necesaria: sin ella un entrenador ajeno tomaría el bloqueo de la fila del cliente (lo cubre un test que sostiene el bloqueo desde otra transacción).
- **Mutantes equivalentes (sin test que los mate, por diseño):** `return reply;` por `return;` en la guardia de identidad; quitar `where used_at is null` en el borrado de la reemisión (todas las invitaciones del cliente se borran de todas formas); y quitar `if (perfil.tipo !== "entrenador")` en la ruta de reemisión, porque la matriz ya niega a quien no es entrenador y esa línea solo estrecha el tipo para TypeScript.
- **Un test de la vigencia era una tautología** (comparaba el cálculo contra sí mismo); se cambió por una fecha literal.
- **Un fallo concurrente podía contaminar a los tests siguientes**, y ocultar así la causa original. Los tests de base de datos empiezan cada uno con `TRUNCATE trainers CASCADE`, por eso solo se ejecutan contra una base local o de CI.
- **Un título `wip(...)` quedó en `main`.** El PR E se fusionó con un solo commit y GitHub usó su mensaje como título. No se reescribe `main`; la próxima vez se edita el título en el cuadro del squash.
- **Fastify rechaza con 400 un `POST` con `content-type: application/json` y cuerpo vacío**, antes de llegar a nuestro código. Se documentó en el README para el cliente móvil.
- **La URL de Neon Auth es la de `AUTH_JWKS_URL` sin `/.well-known/jwks.json`.** Se usó así para la verificación de C18.

## Pendiente tras esta spec

- **Limpieza de los datos de prueba de producción** (las cuentas y filas de las specs 005 y 006), con acuerdo explícito.
- **Registro abierto y autoservicio de entrenadores:** revisar el dominio de confianza, el registro abierto y los límites de uso (CORS, tasa de peticiones) antes de que haya datos reales.
- Listado de clientes del entrenador y revocar o reasignar un vínculo.
- Borrados (`deleted_at`) y clave foránea de `workout_logs` hacia `clients`.
- Unificar los formatos de error de las rutas de cuentas y de sincronización.
