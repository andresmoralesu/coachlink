import { InvalidRequestResponse, SyncChangesResponse } from "@coachlink/contracts";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

const cliente = "11111111-1111-4111-8111-111111111111";
const otroCliente = "33333333-3333-4333-8333-333333333333";

function op(n: number, extra: Record<string, unknown> = {}) {
  return {
    deviceOpId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T10:00:00-05:00",
    ...extra,
  };
}

describe.skipIf(!url)("GET /clients/:clientId/changes", () => {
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

  async function enviar(clientId: string, ops: unknown[]) {
    const response = await app.inject({
      method: "POST",
      url: `/clients/${clientId}/logs`,
      payload: { ops },
    });
    expect(response.statusCode).toBe(200);
  }

  function leer(clientId: string, query = "") {
    return app.inject({ method: "GET", url: `/clients/${clientId}/changes${query}` });
  }

  async function leerOk(clientId: string, query = "") {
    const response = await leer(clientId, query);
    expect(response.statusCode).toBe(200);
    return SyncChangesResponse.parse(response.json());
  }

  it("C6: devuelve las filas con su forma completa", async () => {
    await enviar(cliente, [op(1)]);

    const { changes, hasMore, nextCursor } = await leerOk(cliente);

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      deviceOpId: op(1).deviceOpId,
      exercise: "press banca",
      reps: 8,
      weightKg: 62.5,
      performedAt: "2026-12-04T15:00:00.000Z",
      correctsDeviceOpId: null,
      deletedAt: null,
    });
    const actualizado = changes[0]?.updatedAt ?? "";
    expect(actualizado).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Math.abs(Date.now() - Date.parse(actualizado))).toBeLessThan(5 * 60_000);
    expect(hasMore).toBe(false);
    expect(nextCursor).toBe(changes[0]?.syncSeq);
  });

  it("C6: ordena por syncSeq (orden de inserción), no por performedAt", async () => {
    await enviar(cliente, [
      op(1, { performedAt: "2026-12-04T12:00:00-05:00" }),
      op(2, { performedAt: "2026-12-04T11:00:00-05:00" }),
      op(3, { performedAt: "2026-12-04T10:00:00-05:00" }),
    ]);

    const { changes } = await leerOk(cliente);

    expect(changes.map((c) => c.deviceOpId)).toEqual([
      op(1).deviceOpId,
      op(2).deviceOpId,
      op(3).deviceOpId,
    ]);
    const seqs = changes.map((c) => BigInt(c.syncSeq));
    expect(seqs).toEqual([...seqs].sort((a, b) => (a < b ? -1 : 1)));
    expect(new Set(seqs).size).toBe(3);
  });

  it("C7: recorre todas las filas en páginas sin perder ni repetir", async () => {
    await enviar(cliente, [op(1), op(2), op(3), op(4), op(5)]);

    const vistos: string[] = [];
    let cursor = "0";
    const hasMoreEnCadaPagina: boolean[] = [];
    for (let pagina = 0; pagina < 10; pagina++) {
      const respuesta = await leerOk(cliente, `?after=${cursor}&limit=2`);
      vistos.push(...respuesta.changes.map((c) => c.deviceOpId));
      hasMoreEnCadaPagina.push(respuesta.hasMore);
      cursor = respuesta.nextCursor;
      if (!respuesta.hasMore) break;
    }

    expect(vistos).toEqual([1, 2, 3, 4, 5].map((n) => op(n).deviceOpId));
    expect(hasMoreEnCadaPagina).toEqual([true, true, false]);
  });

  it("C7: con exactamente limit filas, hasMore es false", async () => {
    await enviar(cliente, [op(1), op(2)]);

    const respuesta = await leerOk(cliente, "?limit=2");

    expect(respuesta.changes).toHaveLength(2);
    expect(respuesta.hasMore).toBe(false);
  });

  it("C7: sin filas, nextCursor conserva el after recibido", async () => {
    expect(await leerOk(cliente)).toEqual({ changes: [], nextCursor: "0", hasMore: false });
    expect(await leerOk(cliente, "?after=7")).toEqual({
      changes: [],
      nextCursor: "7",
      hasMore: false,
    });
  });

  it("C7: no devuelve filas de otro cliente", async () => {
    await enviar(cliente, [op(1)]);
    await enviar(otroCliente, [op(2)]);

    const { changes } = await leerOk(cliente);

    expect(changes.map((c) => c.deviceOpId)).toEqual([op(1).deviceOpId]);
  });

  it.each(["?after=abc", "?after=-1", "?after=9223372036854775808", "?limit=0", "?limit=201"])(
    "C8: responde 400 a la consulta inválida %s",
    async (query) => {
      const response = await leer(cliente, query);

      expect(response.statusCode).toBe(400);
      expect(InvalidRequestResponse.safeParse(response.json()).success).toBe(true);
    },
  );

  it("C8: responde 400 a un clientId que no es un uuid", async () => {
    const response = await leer("no-es-un-uuid");

    expect(response.statusCode).toBe(400);
    expect(InvalidRequestResponse.safeParse(response.json()).success).toBe(true);
  });

  it("C9: el peso vuelve como número JSON, sin ceros ni texto", async () => {
    await enviar(cliente, [
      op(1, { weightKg: 62.5 }),
      op(2, { weightKg: 0.01 }),
      op(3, { weightKg: 9999.99 }),
    ]);

    const { changes } = await leerOk(cliente);

    expect(changes.map((c) => c.weightKg)).toEqual([62.5, 0.01, 9999.99]);
  });

  it("C9: todos los múltiplos de 0.25 de 0 a 300 y los extremos vuelven idénticos", async () => {
    const pesos = [...Array.from({ length: 1201 }, (_, i) => i * 0.25), 0.01, 9999.99];
    for (let desde = 0; desde < pesos.length; desde += 100) {
      const lote = pesos
        .slice(desde, desde + 100)
        .map((weightKg, k) => op(desde + k + 1, { weightKg }));
      await enviar(cliente, lote);
    }

    const leidos: number[] = [];
    let cursor = "0";
    let hayMas = true;
    while (hayMas) {
      const pagina = await leerOk(cliente, `?after=${cursor}&limit=200`);
      leidos.push(...pagina.changes.map((c) => c.weightKg));
      cursor = pagina.nextCursor;
      hayMas = pagina.hasMore;
    }

    expect(leidos).toEqual(pesos);
  });
});
