import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";
import { crearAppDePrueba } from "./app-de-prueba.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

const clientId = "11111111-1111-4111-8111-111111111111";

const op = {
  deviceOpId: "22222222-2222-4222-8222-222222222222",
  exercise: "press banca",
  reps: 8,
  weightKg: 62.5,
  performedAt: "2026-12-04T10:00:00-05:00",
};

describe.skipIf(!url)("POST /clients/:clientId/logs: validación (C3)", () => {
  let database: Database;
  let app: FastifyInstance;

  beforeAll(async () => {
    database = createDatabase(url, noop);
    expect((await createMigrator(database.db).migrateToLatest()).error).toBeUndefined();
  });

  // Destructivo: solo contra una base local o de CI, nunca contra la rama coachlink de Neon.
  beforeEach(async () => {
    await sql`TRUNCATE workout_logs`.execute(database.db);
    app = await crearAppDePrueba(database);
  });

  afterEach(() => app.close());

  afterAll(async () => {
    await database.close();
  });

  function post(url: string, payload: unknown) {
    return app.inject({ method: "POST", url, payload: payload as object });
  }

  async function contarRegistros(): Promise<number> {
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(database.db);
    return rows[0]?.n ?? 0;
  }

  it("responde 400 a un cuerpo inválido sin escribir nada", async () => {
    const response = await post(`/clients/${clientId}/logs`, { ops: [] });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
    expect(await contarRegistros()).toBe(0);
  });

  it("responde 400 a un lote de 101 operaciones", async () => {
    const ops = Array.from({ length: 101 }, () => op);

    const response = await post(`/clients/${clientId}/logs`, { ops });

    expect(response.statusCode).toBe(400);
    expect(await contarRegistros()).toBe(0);
  });

  it("responde 403 si el clientId no es un uuid: la guardia niega antes de validar", async () => {
    const response = await post("/clients/abc/logs", { ops: [op] });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "forbidden" });
    expect(await contarRegistros()).toBe(0);
  });

  it("indica qué operación y qué campo fallaron", async () => {
    const response = await post(`/clients/${clientId}/logs`, {
      ops: [op, { ...op, reps: 0 }],
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: "invalid_request",
      issues: [{ path: "ops.1.reps" }],
    });
  });
});
