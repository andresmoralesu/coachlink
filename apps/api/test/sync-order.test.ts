import type { FastifyInstance } from "fastify";
import { sql, type Transaction } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDatabase, type Database } from "../src/database.js";
import { bloquearCliente } from "../src/db/client-lock.js";
import { createMigrator } from "../src/db/migrator.js";
import type { DatabaseSchema } from "../src/db/schema.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

const clienteA = "11111111-1111-4111-8111-111111111111";
const clienteB = "33333333-3333-4333-8333-333333333333";

function op(n: number) {
  return {
    deviceOpId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T10:00:00-05:00",
  };
}

const pausa = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe.skipIf(!url)("orden de sync_seq por cliente (C5)", () => {
  let database: Database;
  let app: FastifyInstance;

  beforeAll(async () => {
    database = createDatabase(url, noop);
    expect((await createMigrator(database.db).migrateToLatest()).error).toBeUndefined();
    app = buildApp({ logLevel: "silent", version: "abc1234", database });
  });

  // Destructivo: solo contra una base local o de CI, nunca contra la rama coachlink de Neon.
  beforeEach(async () => {
    await sql`TRUNCATE workout_logs`.execute(database.db);
  });

  afterAll(async () => {
    await app.close();
    await database.close();
  });

  function enviar(clientId: string, ops: unknown[]) {
    return app.inject({ method: "POST", url: `/clients/${clientId}/logs`, payload: { ops } });
  }

  async function insertarFila(trx: Transaction<DatabaseSchema>, n: number): Promise<bigint> {
    const { rows } = await sql<{ sync_seq: string }>`
      INSERT INTO workout_logs
        (id, client_id, device_op_id, exercise, reps, weight_kg, performed_at)
      VALUES
        (gen_random_uuid(), ${clienteA}, ${op(n).deviceOpId}, 'press banca', 8, 62.5, now())
      RETURNING sync_seq`.execute(trx);
    return BigInt(rows[0]?.sync_seq ?? "0");
  }

  async function leerDesde(cursor: bigint): Promise<bigint[]> {
    const { rows } = await sql<{ sync_seq: string }>`
      SELECT sync_seq FROM workout_logs
      WHERE client_id = ${clienteA} AND sync_seq > ${cursor.toString()}::bigint
      ORDER BY sync_seq`.execute(database.db);
    return rows.map((r) => BigInt(r.sync_seq));
  }

  it("premisa: sin lock, una fila confirmada tarde queda por detrás del cursor del lector", async () => {
    const otro = createDatabase(url, noop);
    try {
      let cursor = 0n;
      let a = 0n;
      let b = 0n;
      await database.db.transaction().execute(async (trxA) => {
        a = await insertarFila(trxA, 1); // A toma el número primero y tarda en confirmar
        b = await otro.db.transaction().execute((trxB) => insertarFila(trxB, 2)); // B confirma antes
        const vistas = await leerDesde(0n);
        expect(vistas).toEqual([b]); // el lector solo ve la de B
        cursor = b;
      });
      // A ya confirmó: su fila existe y tiene un número menor, pero queda por detrás del cursor
      expect(a < b).toBe(true);
      expect(await leerDesde(0n)).toEqual([a, b]);
      expect(await leerDesde(cursor)).toEqual([]);
    } finally {
      await otro.close();
    }
  });

  it("la ruta espera mientras otra transacción tiene el lock del cliente", async () => {
    const otro = createDatabase(url, noop);
    try {
      const { envio, estado } = await otro.db.transaction().execute(async (trx) => {
        await bloquearCliente(trx, clienteA);
        const envio = enviar(clienteA, [op(1)]);
        const estado = await Promise.race([
          envio.then(() => "terminó"),
          pausa(300).then(() => "esperando"),
        ]);
        return { envio, estado };
      });

      expect(estado).toBe("esperando");
      expect((await envio).statusCode).toBe(200);
    } finally {
      await otro.close();
    }
  });

  it("el lock es por cliente: otro cliente no espera", async () => {
    const otro = createDatabase(url, noop);
    try {
      await otro.db.transaction().execute(async (trx) => {
        await bloquearCliente(trx, clienteA);
        const response = await enviar(clienteB, [op(1)]);
        expect(response.statusCode).toBe(200);
      });
    } finally {
      await otro.close();
    }
  });
});
