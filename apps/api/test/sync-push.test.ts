import { SyncPushResponse } from "@coachlink/contracts";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

const clienteA = "11111111-1111-4111-8111-111111111111";
const clienteB = "33333333-3333-4333-8333-333333333333";

function op(n: number, cambios: Record<string, unknown> = {}) {
  return {
    deviceOpId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T10:00:00-05:00",
    ...cambios,
  };
}

describe.skipIf(!url)("POST /clients/:clientId/logs: inserción idempotente (C4)", () => {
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

  async function enviarYLeer(clientId: string, ops: unknown[]) {
    const response = await enviar(clientId, ops);
    expect(response.statusCode).toBe(200);
    return SyncPushResponse.parse(response.json()).results;
  }

  async function contar(): Promise<number> {
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(database.db);
    return rows[0]?.n ?? 0;
  }

  it("inserta las operaciones nuevas y responde applied en el mismo orden", async () => {
    const results = await enviarYLeer(clienteA, [op(1), op(2), op(3)]);

    expect(results.map((r) => r.deviceOpId)).toEqual([
      op(1).deviceOpId,
      op(2).deviceOpId,
      op(3).deviceOpId,
    ]);
    expect(results.map((r) => r.status)).toEqual(["applied", "applied", "applied"]);
    const secuencia = results.map((r) => BigInt(r.syncSeq));
    expect(new Set(secuencia).size).toBe(3);
    expect(secuencia).toEqual([...secuencia].sort((a, b) => Number(a - b)));
    expect(await contar()).toBe(3);
  });

  it("guarda los valores y convierte la hora a un instante UTC", async () => {
    await enviarYLeer(clienteA, [op(1)]);

    const { rows } = await sql<{
      client_id: string;
      exercise: string;
      reps: number;
      weight_kg: string;
      performed_at: Date;
    }>`SELECT client_id, exercise, reps, weight_kg, performed_at FROM workout_logs`.execute(
      database.db,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.client_id).toBe(clienteA);
    expect(rows[0]?.exercise).toBe("press banca");
    expect(rows[0]?.reps).toBe(8);
    expect(Number(rows[0]?.weight_kg)).toBe(62.5);
    expect(rows[0]?.performed_at.toISOString()).toBe("2026-12-04T15:00:00.000Z");
  });

  it("repetir el lote devuelve duplicate con los mismos id y syncSeq y no añade filas", async () => {
    const primera = await enviarYLeer(clienteA, [op(1), op(2)]);
    const segunda = await enviarYLeer(clienteA, [op(1), op(2)]);

    expect(segunda.map((r) => r.status)).toEqual(["duplicate", "duplicate"]);
    expect(segunda.map((r) => r.id)).toEqual(primera.map((r) => r.id));
    expect(segunda.map((r) => r.syncSeq)).toEqual(primera.map((r) => r.syncSeq));
    expect(await contar()).toBe(2);
  });

  it("en un lote mixto marca duplicate lo que ya existía y applied lo nuevo", async () => {
    await enviarYLeer(clienteA, [op(1)]);

    const results = await enviarYLeer(clienteA, [op(1), op(2)]);

    expect(results.map((r) => r.status)).toEqual(["duplicate", "applied"]);
    expect(await contar()).toBe(2);
  });

  it("un deviceOpId repetido dentro del mismo lote es duplicate desde la segunda aparición", async () => {
    const results = await enviarYLeer(clienteA, [op(1), op(1)]);

    expect(results.map((r) => r.status)).toEqual(["applied", "duplicate"]);
    expect(results[1]?.id).toBe(results[0]?.id);
    expect(await contar()).toBe(1);
  });

  it("el mismo deviceOpId en otro cliente es otra operación", async () => {
    await enviarYLeer(clienteA, [op(1)]);

    const results = await enviarYLeer(clienteB, [op(1)]);

    expect(results.map((r) => r.status)).toEqual(["applied"]);
    expect(await contar()).toBe(2);
  });
});
