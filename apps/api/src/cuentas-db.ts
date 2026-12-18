import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { bloquearCuenta } from "./db/client-lock.js";
import type { DatabaseSchema } from "./db/schema.js";
import { type CodigoGenerado, generarCodigo, VIGENCIA_INVITACION_MS } from "./invitaciones.js";

type Db = Kysely<DatabaseSchema>;

export type ResultadoHacerseEntrenador =
  | { resultado: "creado"; trainerId: string }
  | { resultado: "existente"; trainerId: string }
  | { resultado: "ya_es_cliente" };

/**
 * Da perfil de entrenador a una cuenta sin perfil. Es idempotente (repetir devuelve el mismo
 * entrenador) y una cuenta que ya es cliente no puede serlo. El lock por cuenta hace que dos
 * peticiones simultáneas no puedan crear dos perfiles (spec 006, D4).
 */
export async function hacerseEntrenador(db: Db, sub: string): Promise<ResultadoHacerseEntrenador> {
  return db.transaction().execute(async (trx): Promise<ResultadoHacerseEntrenador> => {
    await bloquearCuenta(trx, sub);

    const cliente = await trx
      .selectFrom("clients")
      .select("id")
      .where("auth_user_id", "=", sub)
      .executeTakeFirst();
    if (cliente) return { resultado: "ya_es_cliente" };

    const existente = await trx
      .selectFrom("trainers")
      .select("id")
      .where("auth_user_id", "=", sub)
      .executeTakeFirst();
    if (existente) return { resultado: "existente", trainerId: existente.id };

    const trainerId = randomUUID();
    await trx.insertInto("trainers").values({ id: trainerId, auth_user_id: sub }).execute();
    return { resultado: "creado", trainerId };
  });
}

export interface DatosClienteNuevo {
  trainerId: string;
  name: string;
  email?: string | null;
  /** Solo para tests: fija "ahora" para comprobar la caducidad sin depender del reloj. */
  ahora?: Date;
  /** Solo para tests: permite forzar un fallo en la segunda inserción. */
  generar?: () => CodigoGenerado;
}

export interface ClienteConInvitacion {
  clientId: string;
  code: string;
  expiresAt: Date;
}

/**
 * Crea el cliente (sin cuenta todavía) y su primera invitación en una sola transacción: si
 * falla una, no queda la otra. Del código solo se guarda el hash; el código en claro se
 * devuelve aquí y no se puede volver a obtener.
 */
export async function crearClienteConInvitacion(
  db: Db,
  { trainerId, name, email = null, ahora = new Date(), generar = generarCodigo }: DatosClienteNuevo,
): Promise<ClienteConInvitacion> {
  const { code, codeHash } = generar();
  const clientId = randomUUID();
  const expiresAt = new Date(ahora.getTime() + VIGENCIA_INVITACION_MS);

  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("clients")
      .values({ id: clientId, trainer_id: trainerId, auth_user_id: null, name, email })
      .execute();
    await trx
      .insertInto("invitations")
      .values({
        id: randomUUID(),
        client_id: clientId,
        code_hash: codeHash,
        expires_at: expiresAt,
        used_at: null,
      })
      .execute();
  });

  return { clientId, code, expiresAt };
}

export interface DatosReemision {
  trainerId: string;
  clientId: string;
  ahora?: Date;
}

export type ResultadoReemision =
  | { resultado: "reemitida"; code: string; expiresAt: Date }
  | { resultado: "cliente_no_es_tuyo" }
  | { resultado: "ya_vinculado" };

/**
 * Sustituye la invitación pendiente de un cliente por una nueva. Solo su entrenador puede, y
 * solo mientras el cliente no tenga cuenta. Un cliente ajeno y uno inexistente dan lo mismo,
 * y se comprueba el dueño antes que el vínculo para no revelar el estado de clientes ajenos.
 * El FOR UPDATE sobre el cliente hace que reemitir y canjear no puedan cruzarse.
 */
export async function reemitirInvitacion(
  db: Db,
  { trainerId, clientId, ahora = new Date() }: DatosReemision,
): Promise<ResultadoReemision> {
  const { code, codeHash } = generarCodigo();
  const expiresAt = new Date(ahora.getTime() + VIGENCIA_INVITACION_MS);

  return db.transaction().execute(async (trx): Promise<ResultadoReemision> => {
    const cliente = await trx
      .selectFrom("clients")
      .select(["trainer_id", "auth_user_id"])
      .where("id", "=", clientId)
      .forUpdate()
      .executeTakeFirst();
    if (!cliente || cliente.trainer_id !== trainerId) return { resultado: "cliente_no_es_tuyo" };
    if (cliente.auth_user_id !== null) return { resultado: "ya_vinculado" };

    await trx
      .deleteFrom("invitations")
      .where("client_id", "=", clientId)
      .where("used_at", "is", null)
      .execute();
    await trx
      .insertInto("invitations")
      .values({
        id: randomUUID(),
        client_id: clientId,
        code_hash: codeHash,
        expires_at: expiresAt,
        used_at: null,
      })
      .execute();

    return { resultado: "reemitida", code, expiresAt };
  });
}
