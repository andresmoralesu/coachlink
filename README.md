# coachlink

Plataforma para entrenadores y clientes: registro de entrenamientos que funciona sin conexión, con variaciones semanales propuestas por IA que solo ve el entrenador.

**Estado:** en desarrollo. Lo que existe hoy es la API (`apps/api`) y los contratos que comparte con el cliente (`packages/contracts`): cuentas e invitaciones, registro de entrenamientos idempotente, lectura incremental y correcciones.

## Límites conocidos

- **Registro abierto y autoservicio de entrenadores.** Cualquiera puede crear una cuenta en Neon Auth y hacerse entrenador con `POST /trainers`. Hoy no consigue nada que no sea suyo (un entrenador solo ve a sus propios clientes, y no tiene ninguno hasta que da de alta a uno), pero hay que revisarlo cuando existan datos reales.
- **Sin límite de uso.** Ninguna ruta limita las peticiones por cuenta ni por dirección. La seguridad de los códigos de invitación no depende de eso (tienen 256 bits), pero un abuso de altas sí sería posible.
- **Sin listado de clientes, sin revocar vínculos y sin envío de invitaciones.** El entrenador recibe el código en la respuesta y se lo entrega al cliente por su cuenta. Cambiar o romper un vínculo se hace en la base de datos y surte efecto al instante.
- **Datos de prueba.** La base de producción solo debe contener datos de prueba, nunca datos reales.

## Autenticación

Todas las rutas de sincronización exigen `Authorization: Bearer <JWT de Neon Auth>`. El token es un JWT firmado (EdDSA) que dura 15 minutos; el cliente lo obtiene con `authClient.token()`. `/health` y `/ready` son públicos.

| Respuesta                                           | Cuándo                                                                               | Qué hace el cliente                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 401 `unauthorized` (con `WWW-Authenticate: Bearer`) | Falta el token, es inválido o caducó                                                 | Refresca la sesión y reintenta. No se pierde la cola: cada operación se identifica por `deviceOpId`, así que reenviar es seguro. |
| 403 `forbidden`                                     | Cliente ajeno, entrenador escribiendo, cuenta sin perfil o `clientId` que no es uuid | No reintenta: el resultado no cambiará.                                                                                          |
| 503 `auth_unavailable`                              | El proveedor de identidad no responde                                                | Reintenta con espera creciente.                                                                                                  |

Permisos: un cliente registra y lee solo lo suyo; un entrenador solo lee los registros de sus clientes y no escribe.

## Cuentas e invitaciones

Una cuenta recién creada en Neon Auth no tiene perfil. Para que alguien use la API, su cuenta debe convertirse en **entrenador** o **enlazarse a un cliente** que un entrenador dio de alta. Todas estas rutas exigen `Authorization: Bearer <JWT>` como las de sincronización (401 y 503 como en la tabla anterior). La identidad sale del token; el cuerpo y la URL nunca deciden quién eres.

| Ruta                                  | Quién                        | Éxito                                                                         |
| ------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------- |
| `POST /trainers`                      | Una cuenta sin perfil        | 201 `{ "trainerId" }`; 200 con el mismo id si ya era entrenador               |
| `POST /clients`                       | Un entrenador                | 201 `{ "clientId", "code" }`                                                  |
| `POST /clients/:clientId/invitations` | El entrenador de ese cliente | 201 `{ "code" }`                                                              |
| `POST /invitations/redeem`            | Una cuenta sin perfil        | 200 `{ "clientId" }`; 200 igual si repite con el mismo código                 |
| `GET /me`                             | Cualquier cuenta             | 200 `{ "role": "trainer", "trainerId" }` o `{ "role": "client", "clientId" }` |

`POST /clients` recibe `{ "name": "...", "email": "..." }`: `name` de 1 a 80 caracteres, `email` opcional con formato válido (se guarda en minúsculas, no es único y solo lo ve el entrenador; no sirve para enlazar ni para autenticar).

### El código de invitación

Lo devuelve `POST /clients` y `POST /clients/:clientId/invitations`, **una sola vez**: la base guarda solo su hash y no se puede volver a obtener. El entrenador se lo entrega al cliente, que lo canjea con su propia cuenta. Vale 7 días y es de un solo uso. Si se pierde o caduca, el entrenador emite otro, y eso invalida el anterior.

### Respuestas y qué hace el cliente

| Ruta                                    | Respuesta                            | Cuándo                                                                 | Qué hace el cliente                                                                     |
| --------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /clients` y `/invitations/redeem` | 400 `invalid_request` (con `issues`) | El cuerpo no cumple el esquema                                         | Corrige el dato. No reintenta igual.                                                    |
| `POST /trainers`                        | 409 `already_has_profile`            | La cuenta ya es cliente                                                | Muestra la vista de cliente. No se puede ser las dos cosas.                             |
| `POST /clients`                         | 403 `forbidden`                      | La cuenta no es entrenador (cliente o sin perfil)                      | No reintenta.                                                                           |
| `POST /clients/:clientId/invitations`   | 403 `forbidden`                      | No es tu cliente, no existe o el id no es uuid (todos responden igual) | No reintenta.                                                                           |
| `POST /clients/:clientId/invitations`   | 409 `client_already_linked`          | Tu cliente ya enlazó su cuenta: no hace falta otro código              | Deja de ofrecer reenviar la invitación.                                                 |
| `POST /invitations/redeem`              | 400 `invalid_code`                   | El código está mal formado                                             | Pide al usuario que lo revise.                                                          |
| `POST /invitations/redeem`              | 404 `invitation_not_found`           | El código no existe o ya fue reemplazado por otro                      | Pide al usuario que solicite uno nuevo a su entrenador.                                 |
| `POST /invitations/redeem`              | 410 `invitation_expired`             | Pasaron los 7 días                                                     | Igual: pedir uno nuevo.                                                                 |
| `POST /invitations/redeem`              | 409 `invitation_already_used`        | Lo canjeó otra cuenta                                                  | Pedir uno nuevo.                                                                        |
| `POST /invitations/redeem`              | 409 `already_has_profile`            | La cuenta ya es entrenador o ya está enlazada a otro cliente           | No reintenta; entra con su perfil.                                                      |
| `GET /me`                               | 404 `no_profile`                     | Cuenta recién creada, sin perfil                                       | Ofrece «soy entrenador» (`POST /trainers`) o «tengo un código» (`/invitations/redeem`). |
| `GET /me`                               | 403 `forbidden`                      | La cuenta figura como entrenador y como cliente (no debería ocurrir)   | No reintenta; es un error a investigar.                                                 |

Cada código de error tiene un solo significado. Los reintentos de red son seguros: `POST /trainers` y el canje son idempotentes para la misma cuenta.

> **Cuidado al llamar desde el móvil.** Un `POST` con `content-type: application/json` y el cuerpo vacío lo rechaza Fastify con 400 antes de llegar a nuestro código. `POST /trainers` y `POST /clients/:clientId/invitations` no llevan cuerpo: envíalos sin esa cabecera, o con `{}`.

## Sincronización

El cliente guarda cada registro en su cola local y lo envía cuando hay conexión. Estas son las reglas que la API espera de él (specs 003 y 004).

### Enviar: `POST /clients/:clientId/logs`

Un lote de 1 a 100 operaciones. Cada una lleva un `deviceOpId` (uuid) que **genera el cliente y que identifica a esa operación**: una operación ya registrada no cambia nunca.

| Respuesta | Significa                                                                                                                                                 |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`     | Cada operación llega con `status: applied` (se guardó ahora) o `status: duplicate` (ya estaba, con el mismo contenido). Reenviar un lote igual es seguro. |
| `400`     | El lote es inválido (`invalid_request`, con la ruta del campo que falló). No se guardó nada.                                                              |
| `409`     | Alguna operación reutiliza un `deviceOpId` ya registrado con **otro contenido** (`device_op_conflict`). No se guardó nada del lote, ni siquiera lo nuevo. |

### Qué hacer ante un 409

El cuerpo lista **todos** los conflictos del lote, en su orden. Para cada uno trae el `deviceOpId`, los campos que difieren (`fields`) y el contenido guardado (`stored`) frente al recibido (`received`):

```json
{
  "error": "device_op_conflict",
  "conflicts": [
    {
      "deviceOpId": "aaaaaaaa-0000-4000-8000-000000000001",
      "fields": ["reps"],
      "stored": {
        "exercise": "press banca",
        "reps": 8,
        "weightKg": 62.5,
        "performedAt": "2026-12-04T15:00:00.000Z",
        "correctsDeviceOpId": null
      },
      "received": {
        "exercise": "press banca",
        "reps": 10,
        "weightKg": 62.5,
        "performedAt": "2026-12-04T15:00:00.000Z",
        "correctsDeviceOpId": null
      }
    }
  ]
}
```

Un 409 casi siempre indica que el cliente quiso **cambiar** un registro ya enviado, o que reutilizó un id. La API nunca lo resuelve sola. El cliente debe, para cada operación en conflicto:

1. Si quería cambiar el registro: convertirla en una **corrección**, con un `deviceOpId` nuevo y `correctsDeviceOpId` igual al `deviceOpId` del conflicto, y con el contenido que desea.
2. Si fue un id reutilizado para otra cosa: enviarla como una operación nueva, con un `deviceOpId` nuevo y sin `correctsDeviceOpId`.
3. Reenviar el lote. Las operaciones que no chocaron no se guardaron, así que se envían de nuevo tal cual.

```json
{
  "ops": [
    {
      "deviceOpId": "aaaaaaaa-0000-4000-8000-000000000002",
      "correctsDeviceOpId": "aaaaaaaa-0000-4000-8000-000000000001",
      "exercise": "press banca",
      "reps": 10,
      "weightKg": 62.5,
      "performedAt": "2026-12-04T10:00:00-05:00"
    }
  ]
}
```

### Correcciones

- Una corrección es una fila **nueva**; la original no se modifica.
- `correctsDeviceOpId` debe apuntar a una operación que ya exista para ese cliente, en la base de datos o antes en el mismo lote. Si no existe, o es el propio `deviceOpId`, la respuesta es `400` con la ruta `ops.<n>.correctsDeviceOpId`.
- Reenviar la original después de su corrección responde `duplicate` y no la revierte.
- Se puede corregir una corrección y corregir varias veces la misma operación. El servidor solo guarda y entrega: **la versión vigente es la de mayor `syncSeq`**, y la calcula el cliente.

### Qué cuenta como "el mismo contenido"

Dos operaciones con el mismo `deviceOpId` tienen el mismo contenido si coinciden `exercise` (texto exacto), `reps`, `weightKg` (a centésimas), `performedAt` y `correctsDeviceOpId`. `performedAt` se compara como instante, con precisión de milisegundos: escribirlo con `Z` o con `+00:00`, o con otro desfase que dé el mismo instante, no crea un conflicto.

### Leer: `GET /clients/:clientId/changes?after=<cursor>&limit=<n>`

Devuelve los cambios con `syncSeq` mayor que `after`, ordenados por `syncSeq`. Cada cambio incluye `correctsDeviceOpId` (`null` si no corrige nada). El cliente guarda `nextCursor` y lo usa como siguiente `after`; `hasMore` indica si hay otra página. `syncSeq` y los cursores son texto, y los números pueden tener huecos (un lote rechazado o un reintento también consumen números): es normal.

## Desarrollo

```powershell
pnpm install
pnpm check
```

`pnpm check` ejecuta la comprobación de tipos, el lint y los tests. Los tests que usan la base de datos necesitan `DATABASE_URL` apuntando a un Postgres local; sin ella se saltan, salvo que `REQUIRE_DB=1`, en cuyo caso fallan. Esos tests **borran tablas**: nunca los apuntes a una base con datos que quieras conservar.

## Documentación

- `docs/specs/`: qué se construye y cómo se verifica.
- `docs/adr/`: decisiones de arquitectura y su justificación.
