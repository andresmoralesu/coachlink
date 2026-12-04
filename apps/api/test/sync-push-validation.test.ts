import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { dbNoUsada } from "./helpers.js";

const clientId = "11111111-1111-4111-8111-111111111111";

const op = {
  deviceOpId: "22222222-2222-4222-8222-222222222222",
  exercise: "press banca",
  reps: 8,
  weightKg: 62.5,
  performedAt: "2026-12-04T10:00:00-05:00",
};

describe("POST /clients/:clientId/logs: validación (C3)", () => {
  let app: FastifyInstance;

  function post(url: string, payload: unknown) {
    app = buildApp({
      logLevel: "silent",
      version: "abc1234",
      database: { ping: () => Promise.resolve(), db: dbNoUsada },
    });
    return app.inject({ method: "POST", url, payload: payload as object });
  }

  afterEach(() => app.close());

  it("responde 400 a un cuerpo inválido sin tocar la base de datos", async () => {
    const response = await post(`/clients/${clientId}/logs`, { ops: [] });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
  });

  it("responde 400 a un lote de 101 operaciones", async () => {
    const ops = Array.from({ length: 101 }, () => op);

    const response = await post(`/clients/${clientId}/logs`, { ops });

    expect(response.statusCode).toBe(400);
  });

  it("responde 400 si el clientId no es un uuid", async () => {
    const response = await post("/clients/abc/logs", { ops: [op] });

    expect(response.statusCode).toBe(400);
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
