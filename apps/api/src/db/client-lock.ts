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

/**
 * Serializa las operaciones de una misma cuenta (el `sub` del token) hasta el fin de la
 * transacción. Hacerse entrenador y canjear una invitación comprueban "esta cuenta no tiene
 * perfil" y luego crean uno: sin este lock, dos peticiones a la vez de la misma cuenta pasan
 * la comprobación las dos y la cuenta acaba con dos perfiles (spec 006, D4). Como en
 * bloquearCliente, una colisión de hash solo serializa sin motivo, nunca rompe nada.
 */
export async function bloquearCuenta(trx: Transaction<DatabaseSchema>, sub: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${sub}, 0))`.execute(trx);
}
