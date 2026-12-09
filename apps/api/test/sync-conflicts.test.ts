import {
  InvalidRequestResponse,
  SyncChangesResponse,
  SyncConflictResponse,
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

/** El contenido de `op(n)` tal como lo devuelve el servidor en un 409 (instante en UTC). */
function contenido(cambios: Record<string, unknown> = {}) {
  return {
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T15:00:00.000Z",
    correctsDeviceOpId: null,
    ...cambios,
  };
}

describe.skipIf(!url)("conflictos: mismo deviceOpId con contenido distinto (spec 004)", () => {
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

  async function enviarOk(clientId: string, ops: unknown[]) {
    const response = await enviar(clientId, ops);
    expect(response.statusCode).toBe(200);
    return SyncPushResponse.parse(response.json()).results;
  }

  /** Envía un lote que debe chocar y devuelve la lista de conflictos del 409. */
  async function enviarConflicto(clientId: string, ops: unknown[]) {
    const response = await enviar(clientId, ops);
    expect(response.statusCode).toBe(409);
    return SyncConflictResponse.parse(response.json()).conflicts;
  }

  async function leerGuardado() {
    const { rows } = await sql<{
      device_op_id: string;
      reps: number;
    }>`SELECT device_op_id, reps FROM workout_logs ORDER BY sync_seq`.execute(database.db);
    return rows;
  }

  async function contar(): Promise<number> {
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(database.db);
    return rows[0]?.n ?? 0;
  }

  it("C2: responde 409 con el cuerpo detallado y la fila original no cambia", async () => {
    await enviarOk(cliente, [op(1)]);

    const conflictos = await enviarConflicto(cliente, [op(1, { reps: 10 })]);

    expect(conflictos).toEqual([
      {
        deviceOpId: op(1).deviceOpId,
        fields: ["reps"],
        stored: contenido(),
        received: contenido({ reps: 10 }),
      },
    ]);
    expect(await leerGuardado()).toEqual([{ device_op_id: op(1).deviceOpId, reps: 8 }]);
  });

  it("C2: el cuerpo del 409 es el que declara el contrato", async () => {
    await enviarOk(cliente, [op(1)]);

    const response = await enviar(cliente, [op(1, { reps: 10 })]);

    expect(response.json().error).toBe("device_op_conflict");
    expect(SyncConflictResponse.safeParse(response.json()).success).toBe(true);
  });

  it.each([
    ["exercise", { exercise: "sentadilla" }, { exercise: "sentadilla" }],
    ["reps", { reps: 9 }, { reps: 9 }],
    ["weightKg", { weightKg: 70 }, { weightKg: 70 }],
    [
      "performedAt",
      { performedAt: "2026-12-04T11:00:00-05:00" },
      { performedAt: "2026-12-04T16:00:00.000Z" },
    ],
  ])("C2: detecta el conflicto cuando solo cambia %s", async (campo, enviado, esperado) => {
    await enviarOk(cliente, [op(1)]);

    const conflictos = await enviarConflicto(cliente, [op(1, enviado)]);

    expect(conflictos).toHaveLength(1);
    expect(conflictos[0]?.fields).toEqual([campo]);
    expect(conflictos[0]?.stored).toEqual(contenido());
    expect(conflictos[0]?.received).toEqual(contenido(esperado));
  });

  it("C2: enviar como corrección una operación que se guardó sin corrección es conflicto", async () => {
    await enviarOk(cliente, [op(1), op(2)]);

    const conflictos = await enviarConflicto(cliente, [
      op(2, { correctsDeviceOpId: op(1).deviceOpId }),
    ]);

    expect(conflictos[0]?.fields).toEqual(["correctsDeviceOpId"]);
    expect(conflictos[0]?.stored.correctsDeviceOpId).toBeNull();
    expect(conflictos[0]?.received.correctsDeviceOpId).toBe(op(1).deviceOpId);
  });

  it("C2: y al revés, enviar sin corrección una operación que se guardó como corrección", async () => {
    await enviarOk(cliente, [op(1), op(2, { correctsDeviceOpId: op(1).deviceOpId })]);

    const conflictos = await enviarConflicto(cliente, [op(2)]);

    expect(conflictos[0]?.fields).toEqual(["correctsDeviceOpId"]);
    expect(conflictos[0]?.stored.correctsDeviceOpId).toBe(op(1).deviceOpId);
    expect(conflictos[0]?.received.correctsDeviceOpId).toBeNull();
  });

  it("C4: fields lista todos los campos que difieren, en el orden del contrato", async () => {
    await enviarOk(cliente, [op(1)]);

    const conflictos = await enviarConflicto(cliente, [
      op(1, { weightKg: 70, exercise: "sentadilla", reps: 5 }),
    ]);

    expect(conflictos[0]?.fields).toEqual(["exercise", "reps", "weightKg"]);
  });

  it("C3: un lote con una operación nueva y otra en conflicto no guarda nada", async () => {
    await enviarOk(cliente, [op(1)]);

    await enviarConflicto(cliente, [op(2), op(1, { reps: 10 }), op(3)]);

    expect(await leerGuardado()).toEqual([{ device_op_id: op(1).deviceOpId, reps: 8 }]);
    // Las operaciones del lote rechazado quedan libres: se pueden enviar de nuevo como nuevas.
    const results = await enviarOk(cliente, [op(2), op(3)]);
    expect(results.map((r) => r.status)).toEqual(["applied", "applied"]);
  });

  it("C4: con varios conflictos devuelve todos, en el orden del lote", async () => {
    await enviarOk(cliente, [op(1), op(2)]);

    const conflictos = await enviarConflicto(cliente, [
      op(2, { reps: 10 }),
      op(3),
      op(1, { weightKg: 70 }),
    ]);

    expect(conflictos.map((c) => c.deviceOpId)).toEqual([op(2).deviceOpId, op(1).deviceOpId]);
    expect(conflictos.map((c) => c.fields)).toEqual([["reps"], ["weightKg"]]);
    expect(await contar()).toBe(2);
  });

  it("C5: el mismo deviceOpId dos veces en el lote con contenido distinto es conflicto", async () => {
    const conflictos = await enviarConflicto(cliente, [op(1), op(1, { reps: 10 })]);

    expect(conflictos).toHaveLength(1);
    expect(conflictos[0]?.deviceOpId).toBe(op(1).deviceOpId);
    expect(conflictos[0]?.fields).toEqual(["reps"]);
    // `stored` es la primera aparición, que ya estaba dentro de la transacción.
    expect(conflictos[0]?.stored.reps).toBe(8);
    expect(conflictos[0]?.received.reps).toBe(10);
    expect(await contar()).toBe(0);
  });

  it.each([
    "2026-12-04T15:00:00Z",
    "2026-12-04T15:00:00+00:00",
    "2026-12-04T15:00:00.000Z",
    "2026-12-04T17:00:00+02:00",
    "2026-12-04T15:00:00.000999Z",
  ])("C6: el mismo instante escrito como %s es duplicate, no conflicto", async (performedAt) => {
    await enviarOk(cliente, [op(1)]);

    const results = await enviarOk(cliente, [op(1, { performedAt })]);

    expect(results.map((r) => r.status)).toEqual(["duplicate"]);
    expect(await contar()).toBe(1);
  });

  it("C6: reenviar todos los pesos de 0 a 300 en pasos de 0.25 y los extremos es duplicate", async () => {
    const pesos = [...Array.from({ length: 1201 }, (_, i) => i * 0.25), 0.01, 9999.99];
    const lotes: ReturnType<typeof op>[][] = [];
    for (let desde = 0; desde < pesos.length; desde += 100) {
      lotes.push(
        pesos.slice(desde, desde + 100).map((weightKg, k) => op(desde + k + 1, { weightKg })),
      );
    }
    for (const lote of lotes) await enviarOk(cliente, lote);

    const estados: string[] = [];
    for (const lote of lotes) {
      for (const r of await enviarOk(cliente, lote)) estados.push(r.status);
    }

    expect(estados).toHaveLength(pesos.length);
    expect(new Set(estados)).toEqual(new Set(["duplicate"]));
    expect(await contar()).toBe(pesos.length);
  }, 30_000);

  it("C7: dos peticiones simultáneas con el mismo deviceOpId y contenido distinto: una se guarda y la otra recibe 409", async () => {
    for (let ronda = 1; ronda <= 10; ronda++) {
      const [a, b] = await Promise.all([
        enviar(cliente, [op(ronda, { reps: 10 })]),
        enviar(cliente, [op(ronda, { reps: 12 })]),
      ]);

      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const ganadora = a.statusCode === 200 ? 10 : 12;
      const perdedora = a.statusCode === 200 ? b : a;
      const conflictos = SyncConflictResponse.parse(perdedora.json()).conflicts;
      expect(conflictos[0]?.stored.reps).toBe(ganadora);
      const guardadas = (await leerGuardado()).filter(
        (f) => f.device_op_id === op(ronda).deviceOpId,
      );
      expect(guardadas).toEqual([{ device_op_id: op(ronda).deviceOpId, reps: ganadora }]);
    }
  });

  it("C7: dos peticiones simultáneas idénticas: una es applied y la otra duplicate, con una sola fila", async () => {
    for (let ronda = 1; ronda <= 10; ronda++) {
      const [a, b] = await Promise.all([
        enviar(cliente, [op(ronda)]),
        enviar(cliente, [op(ronda)]),
      ]);

      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      const estados = [a, b].map((r) => SyncPushResponse.parse(r.json()).results[0]?.status);
      expect(estados.sort()).toEqual(["applied", "duplicate"]);
    }
    expect(await contar()).toBe(10);
  });

  it("C11: original, corrección, original, corrección: la corrección sigue siendo la última", async () => {
    const original = op(1);
    const correccion = op(2, { reps: 10, correctsDeviceOpId: op(1).deviceOpId });

    const estados: string[] = [];
    for (const lote of [[original], [correccion], [original], [correccion]]) {
      for (const r of await enviarOk(cliente, lote)) estados.push(r.status);
    }

    expect(estados).toEqual(["applied", "applied", "duplicate", "duplicate"]);
    const response = await app.inject({ method: "GET", url: `/clients/${cliente}/changes` });
    const { changes } = SyncChangesResponse.parse(response.json());
    expect(changes.map((c) => [c.deviceOpId, c.reps, c.correctsDeviceOpId])).toEqual([
      [op(1).deviceOpId, 8, null],
      [op(2).deviceOpId, 10, op(1).deviceOpId],
    ]);
  });

  it("una referencia de corrección inválida gana sobre un conflicto: responde 400 y no guarda nada", async () => {
    await enviarOk(cliente, [op(1)]);

    const response = await enviar(cliente, [
      op(1, { reps: 10 }),
      op(2, { correctsDeviceOpId: op(9).deviceOpId }),
    ]);

    expect(response.statusCode).toBe(400);
    expect(InvalidRequestResponse.parse(response.json()).issues.map((i) => i.path)).toEqual([
      "ops.1.correctsDeviceOpId",
    ]);
    expect(await contar()).toBe(1);
  });
});
