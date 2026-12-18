# Spec 006: Cuentas, perfiles e invitaciones

**Estado:** borrador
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
6. **F. Verificación y cierre:** producción (C16), README, registro de verificación y limpieza de los datos de prueba, con acuerdo explícito.

## Registro de verificación

Se completa al cerrar la spec, con la misma tabla de la 005 (Criterio, Estado, Evidencia).

## Desviaciones y hallazgos

Ninguno todavía.
