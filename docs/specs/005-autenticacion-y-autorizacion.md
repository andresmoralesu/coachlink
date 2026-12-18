# Spec 005: Autenticación y autorización de la API

**Estado:** implementada y verificada (2026-12-18)
**Fecha:** 2026-12-10
**Depende de:** spec 003 (API de sincronización), spec 004 (correcciones y conflictos), ADR-0007 (acceso a datos)

## Problema y objetivo

Hoy cualquiera que conozca el `clientId` de otra persona puede leer y escribir sus registros (límite conocido desde la spec 003, repetido en el README). Esta spec cierra ese hueco para los dos endpoints que existen:

1. **Autenticación:** saber quién hace cada petición. La identidad la entrega un proveedor externo (Managed Better Auth de Neon); la API solo **verifica** el token que ese proveedor emite.
2. **Autorización:** decidir qué puede hacer esa persona. Un cliente solo accede a sus propios registros; un entrenador solo lee los de los clientes que tiene vinculados.

Incluye una migración aditiva (004) con las tablas mínimas para saber quién es entrenador, quién es cliente y quién entrena a quién.

## Fuera de alcance

- **Registro, inicio de sesión y pantallas.** Los resuelve el proveedor y el futuro cliente. La API no emite tokens.
- **Invitaciones y alta de clientes** (spec 006). Mientras tanto, los entrenadores, los clientes y su vínculo se crean a mano en la base (runbook en esta spec), lo cual es aceptable porque no hay usuarios reales.
- **Refresco de tokens y manejo de sesión en el cliente.** Esta spec solo documenta lo que el cliente debe hacer ante un 401 (C17).
- **Las propuestas de variación con IA.** Aún no existen, pero el diseño deja el rol disponible para que, cuando lleguen, solo el entrenador las vea.
- **Límite de tasa, CORS, autenticación en dos pasos, registro de auditoría.**
- **Borrados** y la **unificación de los formatos de error** siguen pendientes por separado (specs 003 y 004).
- **Rutinas asignadas por el entrenador.** El entrenador suministrará la rutina de cada día y el cliente registrará lo que cumple. Es otro recurso con su propia spec; los permisos por acción (D7) lo acomodan sin cambiar las reglas de esta.

## Criterios de aceptación

Cada criterio indica cómo se verifica. Los tests no dependen del proveedor real: firman tokens con un par de claves local y la API verifica contra un JWKS local (D2).

**Autenticación**

- **C1. Sin token no hay acceso.** `POST /clients/:clientId/logs` y `GET /clients/:clientId/changes` sin cabecera `Authorization: Bearer` responden 401 con `{ "error": "unauthorized" }` y la cabecera `WWW-Authenticate: Bearer`. No se toca la base de datos. Verificación: un test por endpoint que además comprueba que no se guardó ni se leyó nada.
- **C2. Un token inválido no entra.** Responde 401: token mal formado, firma de otra clave, emisor (`iss`) distinto, audiencia (`aud`) distinta, token expirado, y token sin identificador de usuario (`sub`). Verificación: un test por caso, con la misma respuesta para todos (el cliente no debe poder distinguir por qué falló).
- **C3. Un token válido llega a la autorización.** Firma correcta, emisor y audiencia esperados, no expirado (con una tolerancia de reloj de 30 segundos): la petición sigue su curso. Verificación: test de integración con un token firmado con la clave local.
- **C4. Rotación de claves.** Una clave nueva publicada en el JWKS se acepta sin reiniciar la API; una clave retirada deja de aceptarse. Verificación: test con un servidor JWKS local que cambia su contenido.
- **C5. Falla cerrado.** Si el JWKS no se puede obtener y la clave no está en caché, la respuesta es 503 `{ "error": "auth_unavailable" }`, no un acceso sin verificar. Verificación: test con la URL del JWKS apuntando a un puerto cerrado.
- **C6. Ninguna ruta se queda sin proteger.** Toda ruta registrada exige autenticación salvo una lista explícita (`/health`, `/ready`). Verificación: un test recorre las rutas de la aplicación y falla si aparece una que no está protegida ni en la lista.

**Autorización**

- **C7. El cliente accede a lo suyo.** Un cliente autenticado puede enviar y leer los registros de su propio `clientId`. Verificación: tests de ambos endpoints.
- **C8. El cliente no accede a lo de otros.** Con el `clientId` de otro cliente, ambos endpoints deniegan y no se escribe ni se lee nada. Verificación: tests de ambos endpoints con el estado de la base antes y después.
- **C9. El entrenador lee a sus clientes.** Un entrenador puede leer (`GET /changes`) los registros de un cliente vinculado a él, y no los de un cliente que no lo está. Verificación: tests de ambos casos.
- **C10. El entrenador no escribe registros de sus clientes.** `POST /logs` de un entrenador responde 403 `{ "error": "forbidden" }` y no guarda nada. Verificación: test.
- **C11. Una cuenta sin perfil no tiene acceso.** Un usuario autenticado que no es entrenador ni cliente recibe 403 en ambos endpoints. Verificación: test.
- **C12. Matriz completa.** Un test parametrizado recorre rol (cliente, entrenador vinculado, entrenador no vinculado, sin perfil) por endpoint por `clientId` propio o ajeno, y fija la respuesta esperada de cada celda. Verificación: el propio test, con la tabla de decisión escrita en él.
- **C13. El permiso sale del token y de la base, no de la URL ni del cuerpo.** El `clientId` de la ruta solo dice a qué recurso se quiere acceder; nunca otorga permiso. Verificación: los tests de C8 y C9 usan identificadores válidos de otro cliente.

**Datos**

- **C14. La migración 004 es aditiva.** Añade las tablas de entrenadores y clientes sin modificar `workout_logs`. Verificación: un test aplica la 003, inserta filas, aplica la 004 y comprueba que siguen intactas; revertir la 004 la deja como estaba.
- **C15. Revocar un vínculo surte efecto de inmediato.** Si se desvincula a un cliente de su entrenador, la siguiente petición de ese entrenador se deniega aunque su token siga vigente (el rol no viaja en el token, D1). Verificación: test que desvincula entre dos peticiones con el mismo token.

**Operación**

- **C16. Producción.** La API desplegada exige el token de Managed Better Auth real: sin token 401, con el token de una cuenta de prueba vinculada 200 y con el de otra cuenta 403 o 404. CI y Smoke siguen en verde. Al cerrar, las cuentas y filas de prueba se limpian con un borrado acordado antes.
- **C17. Regresión y contrato con el cliente.** La suite de las specs 003 y 004 pasa con un token de prueba, sin cambiar lo que comprueba. El README sustituye el límite conocido de "sin autenticación" por la descripción del contrato: qué token se manda, qué significan 401, 403 y 503, y qué debe hacer el cliente (refrescar la sesión y reintentar ante un 401; la cola de operaciones no se pierde porque la idempotencia depende de `deviceOpId`, no del token). Verificación: `pnpm check`, CI y el texto en el README.

## Diseño mínimo

**Decisiones y por qué.**

- **D1. El token prueba quién eres; los permisos viven en nuestras tablas.** El token dura 15 minutos y no se puede revocar a mitad de camino. Si el rol o el vínculo viajaran dentro de él, revocar un acceso tardaría hasta 15 minutos en surtir efecto (C15).
- **D2. Verificación sin estado con JWKS.** La API descarga las claves públicas del proveedor, las cachea y verifica la firma sin llamar al proveedor en cada petición. Solo se necesita una dirección pública: no hay ningún secreto que guardar en Render.
- **D3. Se verifican emisor y audiencia, no solo la firma.** Una firma válida solo demuestra que el token vino de esa autoridad; `iss` y `aud` demuestran que era para esta aplicación.
- **D4. Denegar por defecto.** Toda ruta nueva nace protegida; hay que declarar explícitamente que una ruta es pública (C6).
- **D5. Falla cerrado.** Ante la duda (JWKS inaccesible), no se concede acceso (C5).
- **D6. La verificación es una dependencia inyectable.** La aplicación recibe el verificador al construirse. Producción lo configura con la dirección del proveedor y los tests con un JWKS local, de modo que ningún test llama a internet y el camino que se prueba es el mismo que el real.
- **D7. Los permisos se expresan por acción, no por rol.** La función de decisión recibe una acción (`leer registros`, `escribir registros`) y no solo un rol. Cuando existan las rutinas, el entrenador gana `escribir rutinas` sin tocar las reglas de los registros.

**Verificación del token.** Con la librería `jose`: `createRemoteJWKSet` sobre `<URL de Neon Auth>/.well-known/jwks.json` y `jwtVerify` con `issuer`, `audience` y `clockTolerance`. Los tokens de Neon Auth se firman con EdDSA (Ed25519) y expiran a los 15 minutos. La configuración (la URL del proveedor) se valida al arrancar y, si falta, la aplicación no arranca.

**Modelo de datos** (migración 004, aditiva; la forma exacta se fija con los tests de C14):

```sql
CREATE TABLE trainers (
  id uuid PRIMARY KEY,
  auth_user_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clients (
  id uuid PRIMARY KEY,
  trainer_id uuid NOT NULL REFERENCES trainers (id),
  auth_user_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

`clients.id` es el mismo `clientId` que ya usan las rutas y `workout_logs.client_id`. `auth_user_id` es el identificador de usuario del proveedor, guardado como texto y **sin clave foránea** hacia el esquema `neon_auth`, que gestiona Neon y puede cambiar. En `clients` puede ser nulo hasta que la persona reclame la cuenta (spec 006). `workout_logs` no cambia ni gana clave foránea: los datos de prueba existentes no pertenecen a ningún cliente y dejan de ser accesibles.

**Flujo de cada petición protegida:**

1. Se lee `Authorization: Bearer`; si falta o está mal formada, 401.
2. Se verifica el token (D2, D3); si falla, 401 con el mismo cuerpo para todas las causas, salvo la indisponibilidad del JWKS (503).
3. Se toma `sub` como identidad. Se busca en `clients` (con ese `auth_user_id`) y en `trainers`.
4. Se decide con una función pura: `cliente` solo con su propio `clientId`; `entrenador` solo lectura y solo de los clientes cuyo `trainer_id` es el suyo; cualquier otro caso, denegado.
5. Solo entonces se ejecuta la lógica de las specs 003 y 004, sin cambios.

**Alta manual hasta la spec 006** (runbook, se completa al implementar): insertar el entrenador y el cliente con el `sub` de la cuenta creada en el proveedor.

**Alternativas descartadas.**

- **Roles y vínculos dentro del token (claims).** Evita una consulta, pero la revocación deja de ser inmediata (D1).
- **Consultar al proveedor en cada petición.** Más simple de razonar, pero añade una llamada de red a cada petición y un punto de fallo; el JWKS ya permite verificar localmente.
- **Row-Level Security con la Data API de Neon.** Traslada la autorización a la base. Es una opción seria, pero el proyecto no usa la Data API y la lógica de permisos quedaría fuera del código que probamos. Se reevalúa si la API deja de ser el único acceso a los datos.
- **Implementar la autenticación nosotros** (contraseñas, hashing, recuperación). Decidido el 2026-12-10: se delega en el proveedor para no cargar con esa superficie de riesgo.
- **Una clave de API compartida.** No distingue personas y no permite autorizar por cliente.

## Riesgos y preguntas abiertas

- **Madurez del proveedor.** La documentación de Managed Better Auth no declara si el servicio es estable o beta, y la gestión por API sí se marca como beta. Mitigación: la API solo depende de un JWKS, un emisor y una audiencia, así que cambiar de proveedor es configuración, aunque los identificadores de usuario cambiarían y habría que reasignar `auth_user_id`.
- **Requisitos del proveedor (resuelto 2026-12-10).** El proyecto de Neon está en AWS US East 2 (Ohio) y no tiene restricciones de IP, así que cumple los requisitos de Managed Better Auth. Se habilitó en la rama `dev` el 2026-12-15 (ver "Resultado del experimento").
- **Qué claim lleva el identificador.** Se asume `sub`. Se confirma decodificando un token real en un experimento previo a implementar, no de memoria (C2 exige `sub`).
- **Duración del token frente a la cola offline.** Un token de 15 minutos caduca con el teléfono sin conexión. No se pierden operaciones, porque cada una se identifica por `deviceOpId`; al recuperar conexión el cliente refresca la sesión y reenvía. Consta en el README (C17).
- **Disponibilidad del JWKS.** Con la caché de `jose`, una caída breve del proveedor no tumba la API; una caída larga con la caché vacía sí (C5). Se acepta.
- **Los tests existentes necesitan un token.** Los de las specs 003 y 004 llaman a las rutas directamente. Se resuelve con un único ayudante de tests que crea la aplicación y firma tokens (PR B), antes de exigir autenticación, para que ese cambio mecánico no se mezcle con el de comportamiento.
- **Smoke (resuelto).** El workflow `smoke.yml` solo llama a `/health` y `/ready`, que permanecen públicas (C6), y no usa secretos. No necesita token y no debe recibir ninguno.
- **Decisión: 403 al acceder a un cliente ajeno (2026-12-10).** Es más claro para depurar y los identificadores son uuid no adivinables. Se reevalúa con la spec 006 si aparecen listados.
- **Decisión: el entrenador no escribe registros de entrenamiento (2026-12-10).** Cada cliente registra sus pesos, series y rutinas completadas. El entrenador asignará la rutina de cada día, pero eso es un recurso distinto, fuera de esta spec.
- **Decisión: un cliente tiene un solo entrenador (2026-12-10).** Una columna `trainer_id`. Si hiciera falta más de uno, se cambia por una tabla de vínculos en una migración posterior.
- **Decisión: una cuenta es entrenador o cliente, no ambas (2026-12-10).** La regla de C12 asume roles excluyentes. Se reevalúa si alguien necesita ambos papeles.
## Plan de PRs

Pequeños y con TDD (tests en rojo primero):

1. **A. Esta spec.**
2. **B. Preparación de tests:** ayudante que construye la aplicación con un verificador local y firma tokens de prueba. Sin cambio de comportamiento.
3. **C. Verificador de tokens:** módulo con `jose`, configuración y tests de C2 a C5, sin tocar aún las rutas.
4. **D. Migración 004** y tablas (C14).
5. **E. Autorización:** función de decisión y la matriz (C7 a C13, C15).
6. **F. Rutas protegidas:** se aplica todo a los dos endpoints, se adaptan los tests existentes (C1, C6, C17).
7. **G. Verificación y cierre:** producción (C16), README, registro de verificación y retirada del límite conocido en el README y en la spec 003.

Antes del PR C hay un experimento corto: habilitar Managed Better Auth en la rama `coachlink` de Neon, crear una cuenta de prueba y decodificar su token para confirmar emisor, audiencia y el claim del identificador.

## Registro de verificación

| Criterio | Estado | Evidencia |
|---|---|---|
| C1 | Verificado | Tests del verificador (`auth-verificador`): token válido, firma incorrecta y token caducado. |
| C2 | Verificado | Tests del verificador: exige `sub`; el emisor se compara con el origen de la URL de Neon Auth. |
| C3 | Verificado | Tests del verificador: emisor y audiencia distintos de los esperados se rechazan. |
| C4 | Verificado | Tests del verificador remoto (`auth-verificador-remoto`) contra un JWKS local. |
| C5 | Verificado | Tests de la guardia (`auth-guard`) y de `sync-auth`: proveedor caído responde 503 `auth_unavailable`, sin conceder acceso. |
| C6 | Verificado | `sync-auth-cobertura.test.ts` (PR #60): recorre las rutas registradas y exige 401 sin token salvo `/health` y `/ready`. Probado con 4 mutaciones. |
| C7–C13 | Verificado | Tests de `authorization` (decisión pura), `authorization-db`, `auth-guard` y `sync-auth` (rutas reales con base de datos). La matriz se probó con mutaciones en el PR E (#57); el cableado, en el PR F2 (#59). |
| C14 | Verificado | Tests de la migración 004 (vínculo entrenador-cliente y `auth_user_id`). |
| C15 | Verificado | `sync-auth-cobertura.test.ts` (PR #60): al cambiar el entrenador de un cliente, el mismo token pierde el acceso. Probado con una mutación que cachea el dueño. |
| C16 | Verificado | 2026-12-17, contra `https://coachlink-api.onrender.com` con un token real de Neon Auth: cliente propio 200; cliente ajeno 403; token alterado 401; registro propio `applied`; reenvío `duplicate`; registro en cliente ajeno 403. Sin token: 401 con `WWW-Authenticate: Bearer`. |
| C17 | Verificado | La sección «Autenticación» del README describe cabecera, expiración, 401, 403 y 503. |

Las cuentas y filas de prueba creadas en producción para C16 se conservan hasta el cierre de la spec 006, por decisión explícita; ahí se borran.

## Desviaciones y hallazgos

- **Neon Auth exige `Origin` para registrarse e iniciar sesión por API.** Sin la cabecera responde `MISSING_ORIGIN`; con un origen no listado, `INVALID_ORIGIN` (403). Se añadió `https://coachlink-api.onrender.com` como dominio de confianza en Neon y se deja ahí.
- **«Create user» de la consola de Neon no pide contraseña.** El usuario creado así no tiene contraseña; para probar C16 se creó la cuenta por `POST /sign-up/email`.
- **`clientId` que no es uuid pasó de 400 a 403.** La autorización va antes que la validación, para no revelar qué clientes existen. Se actualizó el test de la spec 003 (C3) que esperaba 400.
- **Un mutante equivalente.** Registrar `syncRoutes` con `app.register` dentro del plugin protegido sigue protegido (Fastify anida el registro en ese contexto). La mutación válida es registrarlo fuera del plugin.
- **C6 tenía un hueco.** La primera versión del test no veía rutas registradas en la raíz ni comprobaba que las públicas siguieran siéndolo. Lo detectaron las propias mutaciones y se cerró en el PR #60 con `printRoutes`.
- **Registro abierto.** Neon Auth permite crear cuentas a cualquiera. Es inocuo hoy (una cuenta sin perfil recibe 403 en todo) y se revisará con la spec 006.

## Pendiente tras esta spec

- Spec 006: invitaciones, alta de clientes y vínculo entrenador-cliente.
- Las propuestas de variación con IA visibles solo para el entrenador.
- Límite de tasa y CORS cuando exista un cliente web o móvil.
- Borrados (`deleted_at`) y su modelado como corrección.
- Migración "contract" que elimina el índice `workout_logs_sync_idx`.
- Unificar el formato de los errores.

## Resultado del experimento (2026-12-15)

Se habilitó Managed Better Auth en la rama `dev` de Neon (no en producción), con registro por correo sin verificación, y se creó una cuenta desechable. El JWT real se obtuvo con `GET <AUTH_URL>/token` usando la sesión de esa cuenta y se decodificó.

- **Algoritmo y claves.** `EdDSA` (Ed25519), con `kid` en la cabecera. El JWKS en `<AUTH_URL>/.well-known/jwks.json` publica una clave cuyo `kid` coincide con el del token.
- **Vigencia.** 900 segundos (`exp - iat`), es decir 15 minutos.
- **Identidad.** `sub` es igual al `id` del usuario y al `id` de `neon_auth."user"`. Ese valor se guarda como `auth_user_id`.
- **`iss` y `aud`.** Ambos son el origen del servicio de autenticación, sin el camino `/neondb/auth`. La Auth URL y el JWKS sí llevan ese camino. El verificador se configura con dos valores distintos: la URL del JWKS y el emisor (que también es la audiencia). Un test debe fijar que un token con `iss` igual a la Auth URL completa se rechaza.
- **Claim `role`.** Vale `authenticated` para todos los usuarios: es el rol de Postgres de la Data API de Neon, no un rol de la aplicación. El verificador lo ignora y los permisos salen de `trainers` y `clients` (D1).
- **Otros claims.** El token trae `email`, `name` y `emailVerified`. No se usan para autorizar.
- **Registro abierto.** Neon avisa de que cualquiera puede registrarse en la app y que restringir registros llegará más adelante. Tener cuenta no da acceso: una cuenta sin perfil recibe 403 (C11, D4).
