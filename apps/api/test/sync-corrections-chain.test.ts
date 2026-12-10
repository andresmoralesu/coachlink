import {
  InvalidRequestResponse,
  SyncChangesResponse,
  SyncPushResponse,
} from "@coachlink/contracts";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

const cliente = "11111111-1111-4111-8111-111111111111";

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

/** La operación `n`, con `reps` repeticiones, que corrige a la operación `corregida`. */
function corrige(n: number, corregida: number, reps: number) {
  return op(n, { reps, correctsDeviceOpId: op(corregida).deviceOpId });
}

type Cambio = SyncChangesResponse["changes"][number];

/**
 * La versión vigente de un grupo de operaciones, tal como la calcula el cliente según el
 * README: la de mayor `syncSeq`. El servidor solo guarda y entrega.
 */
function vigente(cambios: Cambio[], deviceOpIds: string[]): Cambio {
  const grupo = cambios.filter((c) => deviceOpIds.includes(c.deviceOpId));
  const masReciente = grupo.reduce((a, b) => (BigInt(b.syncSeq) > BigInt(a.syncSeq) ? b : a));
  return masReciente;
}

describe.skipIf(!url)("cadenas de correcciones (spec 004, pendiente de la verificación)", () => {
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

  function enviar(ops: unknown[]) {
    return app.inject({ method: "POST", url: `/clients/${cliente}/logs`, payload: { ops } });
  }

  async function enviarOk(ops: unknown[]) {
    const response = await enviar(ops);
    expect(response.statusCode).toBe(200);
    return SyncPushResponse.parse(response.json()).results;
  }

  async function leerCambios(): Promise<Cambio[]> {
    const response = await app.inject({ method: "GET", url: `/clients/${cliente}/changes` });
    expect(response.statusCode).toBe(200);
    return SyncChangesResponse.parse(response.json()).changes;
  }

  async function contar(): Promise<number> {
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(database.db);
    return rows[0]?.n ?? 0;
  }

  it("se puede corregir una corrección: la cadena se guarda y la última es la vigente", async () => {
    await enviarOk([op(1)]);
    await enviarOk([corrige(2, 1, 10)]);

    const results = await enviarOk([corrige(3, 2, 12)]);

    expect(results.map((r) => r.status)).toEqual(["applied"]);
    const cambios = await leerCambios();
    expect(cambios.map((c) => [c.deviceOpId, c.reps, c.correctsDeviceOpId])).toEqual([
      [op(1).deviceOpId, 8, null],
      [op(2).deviceOpId, 10, op(1).deviceOpId],
      [op(3).deviceOpId, 12, op(2).deviceOpId],
    ]);
    const todas = [op(1), op(2), op(3)].map((o) => o.deviceOpId);
    expect(vigente(cambios, todas).reps).toBe(12);
  });

  it("se pueden corregir varias veces la misma operación: todas se guardan y la vigente es la de mayor syncSeq", async () => {
    await enviarOk([op(1)]);
    await enviarOk([corrige(2, 1, 10)]);

    const results = await enviarOk([corrige(3, 1, 12)]);

    expect(results.map((r) => r.status)).toEqual(["applied"]);
    const cambios = await leerCambios();
    expect(cambios.map((c) => [c.deviceOpId, c.reps, c.correctsDeviceOpId])).toEqual([
      [op(1).deviceOpId, 8, null],
      [op(2).deviceOpId, 10, op(1).deviceOpId],
      [op(3).deviceOpId, 12, op(1).deviceOpId],
    ]);
    const todas = [op(1), op(2), op(3)].map((o) => o.deviceOpId);
    expect(vigente(cambios, todas).reps).toBe(12);
  });

  it("una cadena entera en un solo lote se guarda en orden", async () => {
    const results = await enviarOk([op(1), corrige(2, 1, 10), corrige(3, 2, 12)]);

    expect(results.map((r) => r.status)).toEqual(["applied", "applied", "applied"]);
    const seqs = results.map((r) => BigInt(r.syncSeq));
    expect(seqs).toEqual([...seqs].sort((a, b) => (a < b ? -1 : 1)));
    expect(new Set(seqs).size).toBe(3);
    expect(await contar()).toBe(3);
  });

  it("reenviar la cadena entera es duplicate con los mismos id y syncSeq, y la vigente no cambia", async () => {
    const lote = [op(1), corrige(2, 1, 10), corrige(3, 2, 12)];
    const primera = await enviarOk(lote);

    const segunda = await enviarOk(lote);

    expect(segunda.map((r) => r.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(segunda.map((r) => r.id)).toEqual(primera.map((r) => r.id));
    expect(segunda.map((r) => r.syncSeq)).toEqual(primera.map((r) => r.syncSeq));
    expect(await contar()).toBe(3);
    const todas = [op(1), op(2), op(3)].map((o) => o.deviceOpId);
    expect(vigente(await leerCambios(), todas).reps).toBe(12);
  });

  it("una corrección de una corrección que va antes de su referencia en el lote responde 400 y no guarda nada", async () => {
    const response = await enviar([op(1), corrige(3, 2, 12), corrige(2, 1, 10)]);

    expect(response.statusCode).toBe(400);
    expect(InvalidRequestResponse.parse(response.json()).issues.map((i) => i.path)).toEqual([
      "ops.1.correctsDeviceOpId",
    ]);
    expect(await contar()).toBe(0);
  });

  it("no se puede formar un ciclo: dos operaciones que se corrigen entre sí responden 400", async () => {
    const response = await enviar([
      op(1, { correctsDeviceOpId: op(2).deviceOpId }),
      op(2, { correctsDeviceOpId: op(1).deviceOpId }),
    ]);

    expect(response.statusCode).toBe(400);
    expect(InvalidRequestResponse.parse(response.json()).issues.map((i) => i.path)).toEqual([
      "ops.0.correctsDeviceOpId",
    ]);
    expect(await contar()).toBe(0);
    // Y esas operaciones quedan libres: se pueden enviar después como normales.
    const results = await enviarOk([op(1), op(2)]);
    expect(results.map((r) => r.status)).toEqual(["applied", "applied"]);
  });
});
