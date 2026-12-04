import { sql, type Transaction } from "kysely";
import type { DatabaseSchema } from "./schema.js";

/**
 * Serializa las escrituras de un mismo cliente hasta el fin de la transacción.
 * El número de sync_seq se reparte al insertar y no al confirmar: sin este lock, una
 * transacción puede tomar el 5, otra el 6 y confirmar antes, y un lector que ya pasó
 * por el 6 no vería nunca el 5. Es por cliente porque un hueco solo importa entre filas
 * del mismo cliente; si dos clientes chocan en el hash, solo se serializan sin motivo.
 */
export async function bloquearCliente(
  trx: Transaction<DatabaseSchema>,
  clientId: string,
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${clientId}, 0))`.execute(trx);
}
