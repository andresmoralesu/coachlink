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

/** Una corrección de la operación `n` (más reps, para que el contenido sea distinto). */
function corrige(n: number, corregida: number) {
  return op(n, { reps: 10, correctsDeviceOpId: op(corregida).deviceOpId });
}

describe.skipIf(!url)("correcciones: POST y GET con correctsDeviceOpId (spec 004)", () => {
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

  /** Lo guardado, en orden de inserción: qué operación corrige a cuál. */
  async function leerGuardado() {
    const { rows } = await sql<{
      device_op_id: string;
      reps: number;
      corrects_device_op_id: string | null;
    }>`SELECT device_op_id, reps, corrects_device_op_id FROM workout_logs ORDER BY sync_seq`.execute(
      database.db,
    );
    return rows;
  }

  async function contar(): Promise<number> {
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(database.db);
    return rows[0]?.n ?? 0;
  }

  /** Comprueba un 400 de validación y devuelve las rutas de los campos señalados. */
  async function rutasDelError(clientId: string, ops: unknown[]): Promise<string[]> {
    const response = await enviar(clientId, ops);
    expect(response.statusCode).toBe(400);
    return InvalidRequestResponse.parse(response.json()).issues.map((i) => i.path);
  }

  it("C8: guarda la corrección como fila nueva y la original no cambia", async () => {
    await enviarOk(clienteA, [op(1)]);

    const results = await enviarOk(clienteA, [corrige(2, 1)]);

    expect(results.map((r) => r.status)).toEqual(["applied"]);
    expect(await leerGuardado()).toEqual([
      { device_op_id: op(1).deviceOpId, reps: 8, corrects_device_op_id: null },
      { device_op_id: op(2).deviceOpId, reps: 10, corrects_device_op_id: op(1).deviceOpId },
    ]);
  });

  it("C9: rechaza una referencia que no existe y no guarda nada del lote", async () => {
    const rutas = await rutasDelError(clienteA, [op(1), corrige(2, 9)]);

    expect(rutas).toEqual(["ops.1.correctsDeviceOpId"]);
    expect(await contar()).toBe(0);
  });

  it("C9: rechaza una referencia a una operación de otro cliente", async () => {
    await enviarOk(clienteB, [op(1)]);

    const rutas = await rutasDelError(clienteA, [corrige(2, 1)]);

    expect(rutas).toEqual(["ops.0.correctsDeviceOpId"]);
    expect(await contar()).toBe(1);
  });

  it("C9: rechaza que una operación se corrija a sí misma", async () => {
    const rutas = await rutasDelError(clienteA, [op(1, { correctsDeviceOpId: op(1).deviceOpId })]);

    expect(rutas).toEqual(["ops.0.correctsDeviceOpId"]);
    expect(await contar()).toBe(0);
  });

  it("C10: original y corrección en el mismo lote, con la original primero, se guardan", async () => {
    const results = await enviarOk(clienteA, [op(1), corrige(2, 1)]);

    expect(results.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect((await leerGuardado()).map((f) => f.corrects_device_op_id)).toEqual([
      null,
      op(1).deviceOpId,
    ]);
  });

  it("C10: una corrección antes de su original en el lote responde 400 y no guarda nada", async () => {
    const rutas = await rutasDelError(clienteA, [corrige(2, 1), op(1)]);

    expect(rutas).toEqual(["ops.0.correctsDeviceOpId"]);
    expect(await contar()).toBe(0);
  });

  it("C11: reenviar la original después de su corrección responde duplicate y no la revierte", async () => {
    await enviarOk(clienteA, [op(1)]);
    await enviarOk(clienteA, [corrige(2, 1)]);

    const results = await enviarOk(clienteA, [op(1)]);

    expect(results.map((r) => r.status)).toEqual(["duplicate"]);
    expect(await leerGuardado()).toEqual([
      { device_op_id: op(1).deviceOpId, reps: 8, corrects_device_op_id: null },
      { device_op_id: op(2).deviceOpId, reps: 10, corrects_device_op_id: op(1).deviceOpId },
    ]);
  });

  it("C11: reenviar la corrección responde duplicate con los mismos id y syncSeq", async () => {
    await enviarOk(clienteA, [op(1)]);
    const primera = await enviarOk(clienteA, [corrige(2, 1)]);

    const segunda = await enviarOk(clienteA, [corrige(2, 1)]);

    expect(segunda.map((r) => r.status)).toEqual(["duplicate"]);
    expect(segunda[0]?.id).toBe(primera[0]?.id);
    expect(segunda[0]?.syncSeq).toBe(primera[0]?.syncSeq);
    expect((await leerGuardado()).map((f) => f.corrects_device_op_id)).toEqual([
      null,
      op(1).deviceOpId,
    ]);
  });

  it("C12: GET devuelve correctsDeviceOpId: null en lo normal y el deviceOpId en las correcciones", async () => {
    await enviarOk(clienteA, [op(1), corrige(2, 1)]);

    const response = await app.inject({ method: "GET", url: `/clients/${clienteA}/changes` });

    expect(response.statusCode).toBe(200);
    const { changes } = SyncChangesResponse.parse(response.json());
    expect(changes.map((c) => c.deviceOpId)).toEqual([op(1).deviceOpId, op(2).deviceOpId]);
    expect(changes.map((c) => c.correctsDeviceOpId)).toEqual([null, op(1).deviceOpId]);
  });
});
