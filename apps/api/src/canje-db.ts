import type { Kysely } from "kysely";
import { bloquearCuenta } from "./db/client-lock.js";
import type { DatabaseSchema } from "./db/schema.js";
import { hashCodigo } from "./invitaciones.js";

type Db = Kysely<DatabaseSchema>;

/** El formato de generarCodigo: 32 bytes en base64url, 43 caracteres sin relleno. */
const FORMATO_CODIGO = /^[A-Za-z0-9_-]{43}$/;

export type ResultadoCanje =
  | { resultado: "canjeada"; clientId: string }
  | {
      resultado: "codigo_invalido" | "ya_tiene_perfil" | "no_encontrada" | "expirada" | "ya_usada";
    };

export interface DatosCanje {
  sub: string;
  code: string;
  /** Solo para tests: fija "ahora" para comprobar la caducidad sin depender del reloj. */
  ahora?: Date;
}

/**
 * Vincula una cuenta sin perfil al cliente de una invitación. Las comprobaciones van en el
 * orden de la spec 006: formato, perfil de la cuenta, existencia, caducidad y uso.
 *
 * Se bloquea primero la cuenta y luego la fila del cliente, igual que reemitirInvitacion. La
 * fila del cliente es el punto de serialización: quien cambia las invitaciones de un cliente (este
 * canje o una reemisión) la bloquea antes, así que no hace falta bloquear también la invitación.
 * Bloquear la invitación primero y el cliente después haría que un canje y una reemisión
 * simultáneos se esperasen entre sí y Postgres abortara uno por interbloqueo.
 */
export async function canjearInvitacion(
  db: Db,
  { sub, code, ahora = new Date() }: DatosCanje,
): Promise<ResultadoCanje> {
  if (!FORMATO_CODIGO.test(code)) return { resultado: "codigo_invalido" };
  const codeHash = hashCodigo(code);

  return db.transaction().execute(async (trx): Promise<ResultadoCanje> => {
    await bloquearCuenta(trx, sub);

    // Sin bloquear: solo para saber a qué cliente pertenece, y así poder bloquearlo primero.
    const candidata = await trx
      .selectFrom("invitations")
      .select("client_id")
      .where("code_hash", "=", codeHash)
      .executeTakeFirst();
    if (candidata) {
      await trx
        .selectFrom("clients")
        .select("id")
        .where("id", "=", candidata.client_id)
        .forUpdate()
        .executeTakeFirst();
    }

    // Releída ya con el cliente bloqueado: si una reemisión la borró en medio, no existe.
    const invitacion = await trx
      .selectFrom("invitations")
      .select(["id", "client_id", "expires_at", "used_at"])
      .where("code_hash", "=", codeHash)
      .executeTakeFirst();

    const entrenador = await trx
      .selectFrom("trainers")
      .select("id")
      .where("auth_user_id", "=", sub)
      .executeTakeFirst();
    if (entrenador) return { resultado: "ya_tiene_perfil" };

    const propio = await trx
      .selectFrom("clients")
      .select("id")
      .where("auth_user_id", "=", sub)
      .executeTakeFirst();
    if (propio) {
      // El reintento de la misma cuenta con el mismo código ya canjeado es un éxito (idempotencia).
      if (invitacion && invitacion.client_id === propio.id) {
        return { resultado: "canjeada", clientId: propio.id };
      }
      return { resultado: "ya_tiene_perfil" };
    }

    if (!invitacion) return { resultado: "no_encontrada" };
    if (invitacion.expires_at.getTime() <= ahora.getTime()) return { resultado: "expirada" };
    if (invitacion.used_at !== null) return { resultado: "ya_usada" };

    await trx
      .updateTable("clients")
      .set({ auth_user_id: sub })
      .where("id", "=", invitacion.client_id)
      .execute();
    await trx
      .updateTable("invitations")
      .set({ used_at: ahora })
      .where("id", "=", invitacion.id)
      .execute();

    return { resultado: "canjeada", clientId: invitacion.client_id };
  });
}
