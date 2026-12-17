import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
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

describe.skipIf(!url)("errores de POST /clients/:clientId/logs", () => {
  let database: Database;
  let app: FastifyInstance;

  beforeAll(async () => {
    database = createDatabase(url, noop);
    expect((await createMigrator(database.db).migrateToLatest()).error).toBeUndefined();
  });

  afterEach(() => app.close());

  afterAll(async () => {
    await database.close();
  });

  /**
   * La base de datos real, salvo que abrir una transacción falla con un mensaje que no debe salir
   * al cliente. La guardia consulta la base de verdad, así que la petición pasa la autorización y
   * el fallo ocurre dentro de la ruta, que es lo que este test quiere comprobar.
   */
  function conTransaccionQueFalla(db: Database["db"]): Database["db"] {
    return new Proxy(db, {
      get(objetivo, propiedad) {
        if (propiedad === "transaction") {
          return () => {
            throw new Error("password authentication failed for user secreto");
          };
        }
        const valor = Reflect.get(objetivo, propiedad, objetivo);
        return typeof valor === "function" ? valor.bind(objetivo) : valor;
      },
    });
  }

  async function crearApp(): Promise<FastifyInstance> {
    app = await crearAppDePrueba(database, { db: conTransaccionQueFalla(database.db) });
    return app;
  }

  it("responde 500 genérico y no filtra el error de la base de datos", async () => {
    const response = await (await crearApp()).inject({
      method: "POST",
      url: `/clients/${clientId}/logs`,
      payload: { ops: [op] },
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: "internal_error" });
    expect(response.body).not.toContain("secreto");
  });

  it("conserva el 400 de Fastify cuando el JSON no es válido", async () => {
    const response = await (await crearApp()).inject({
      method: "POST",
      url: `/clients/${clientId}/logs`,
      headers: { "content-type": "application/json" },
      payload: "{no es json",
    });

    expect(response.statusCode).toBe(400);
  });
});
