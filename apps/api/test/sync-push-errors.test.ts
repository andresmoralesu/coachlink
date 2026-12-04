import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { Database } from "../src/database.js";

const clientId = "11111111-1111-4111-8111-111111111111";

const op = {
  deviceOpId: "22222222-2222-4222-8222-222222222222",
  exercise: "press banca",
  reps: 8,
  weightKg: 62.5,
  performedAt: "2026-12-04T10:00:00-05:00",
};

describe("errores de POST /clients/:clientId/logs", () => {
  let app: FastifyInstance;

  /** Una base de datos cuya transacción falla con un mensaje que no debe salir al cliente. */
  const dbQueFalla = {
    transaction: () => {
      throw new Error("password authentication failed for user secreto");
    },
  } as unknown as Database["db"];

  function crearApp(): FastifyInstance {
    app = buildApp({
      logLevel: "silent",
      version: "abc1234",
      database: { ping: () => Promise.resolve(), db: dbQueFalla },
    });
    return app;
  }

  afterEach(() => app.close());

  it("responde 500 genérico y no filtra el error de la base de datos", async () => {
    const response = await crearApp().inject({
      method: "POST",
      url: `/clients/${clientId}/logs`,
      payload: { ops: [op] },
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: "internal_error" });
    expect(response.body).not.toContain("secreto");
  });

  it("conserva el 400 de Fastify cuando el JSON no es válido", async () => {
    const response = await crearApp().inject({
      method: "POST",
      url: `/clients/${clientId}/logs`,
      headers: { "content-type": "application/json" },
      payload: "{no es json",
    });

    expect(response.statusCode).toBe(400);
  });
});
