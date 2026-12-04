import { SyncChangesResponse } from "@coachlink/contracts";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;
const cliente = "11111111-1111-4111-8111-111111111111";

function op(n: number) {
  return {
    deviceOpId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T10:00:00-05:00",
  };
}

describe.skipIf(!url)("C5: escritores concurrentes y un lector", () => {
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

  it("20 escritores con lotes de 20 y un lector: el lector ve las 2000 filas, una sola vez cada una", async () => {
    const escritores = 20;
    const rondas = 5;
    const lote = 20;
    const total = escritores * rondas * lote;

    let terminaron = false;
    let cursor = "0";
    const vistos: string[] = [];

    async function leerPagina() {
      const response = await app.inject({
        method: "GET",
        url: `/clients/${cliente}/changes?after=${cursor}&limit=200`,
      });
      expect(response.statusCode).toBe(200);
      const pagina = SyncChangesResponse.parse(response.json());
      vistos.push(...pagina.changes.map((c) => c.deviceOpId));
      cursor = pagina.nextCursor;
      return pagina;
    }

    const lector = (async () => {
      while (!terminaron) {
        await leerPagina();
      }
      // Vaciado final: cuando ya nadie escribe, se lee hasta el final.
      let pagina = await leerPagina();
      while (pagina.hasMore) {
        pagina = await leerPagina();
      }
    })();

    const escrituras = Promise.all(
      Array.from({ length: escritores }, async (_, e) => {
        for (let r = 0; r < rondas; r++) {
          const ops = Array.from({ length: lote }, (_, k) => op((e * rondas + r) * lote + k + 1));
          const response = await app.inject({
            method: "POST",
            url: `/clients/${cliente}/logs`,
            payload: { ops },
          });
          expect(response.statusCode).toBe(200);
        }
      }),
    ).finally(() => {
      terminaron = true;
    });

    await Promise.all([escrituras, lector]);

    expect(new Set(vistos).size).toBe(total);
    expect(vistos).toHaveLength(total);
  }, 60_000);
});
