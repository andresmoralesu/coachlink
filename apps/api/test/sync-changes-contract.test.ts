import { SyncChange, SyncChangesQuery, SyncChangesResponse } from "@coachlink/contracts";
import { describe, expect, it } from "vitest";

const cambio = {
  id: "5b9d1a4e-3c2f-4d7a-9a51-0f2f9d3b7c11",
  deviceOpId: "00000000-0000-4000-8000-000000000001",
  exercise: "press banca",
  reps: 8,
  weightKg: 62.5,
  performedAt: "2026-12-04T15:00:00.000Z",
  updatedAt: "2026-12-04T15:00:00.000Z",
  syncSeq: "12",
  deletedAt: null,
  correctsDeviceOpId: null,
};

describe("SyncChangesQuery (C7, C8)", () => {
  it("aplica los valores por defecto: after 0 y limit 100", () => {
    expect(SyncChangesQuery.parse({})).toEqual({ after: "0", limit: 100 });
  });

  it("acepta un cursor y un límite válidos, y convierte limit desde texto", () => {
    expect(SyncChangesQuery.parse({ after: "42", limit: "50" })).toEqual({
      after: "42",
      limit: 50,
    });
  });

  it.each(["abc", "-1", "1.5", "01", "", " 5", "9223372036854775808"])(
    "rechaza el cursor inválido %j",
    (after) => {
      expect(SyncChangesQuery.safeParse({ after }).success).toBe(false);
    },
  );

  it("acepta el mayor bigint de Postgres como cursor", () => {
    expect(SyncChangesQuery.safeParse({ after: "9223372036854775807" }).success).toBe(true);
  });

  it.each(["0", "201", "-5", "abc", "", "1.5"])("rechaza limit %j", (limit) => {
    expect(SyncChangesQuery.safeParse({ limit }).success).toBe(false);
  });
});

describe("SyncChangesResponse (C6)", () => {
  it("acepta un cambio con el formato de la API", () => {
    expect(SyncChange.safeParse(cambio).success).toBe(true);
  });

  it("exige updatedAt como fecha ISO", () => {
    const { updatedAt: _omitido, ...sinUpdatedAt } = cambio;
    expect(SyncChange.safeParse(sinUpdatedAt).success).toBe(false);
    expect(SyncChange.safeParse({ ...cambio, updatedAt: "ayer" }).success).toBe(false);
  });

  it("exige deletedAt en null en esta versión", () => {
    expect(SyncChange.safeParse({ ...cambio, deletedAt: "2026-12-04T15:00:00.000Z" }).success).toBe(
      false,
    );
  });

  it("exige correctsDeviceOpId, que puede ser null (C12)", () => {
    const { correctsDeviceOpId: _omitido, ...sinCorrige } = cambio;
    expect(SyncChange.safeParse(sinCorrige).success).toBe(false);
    expect(SyncChange.safeParse({ ...cambio, correctsDeviceOpId: null }).success).toBe(true);
  });

  it("acepta correctsDeviceOpId con un uuid y rechaza lo que no lo es (C12)", () => {
    const uuid = "00000000-0000-4000-8000-000000000002";
    expect(SyncChange.safeParse({ ...cambio, correctsDeviceOpId: uuid }).success).toBe(true);
    expect(SyncChange.safeParse({ ...cambio, correctsDeviceOpId: "abc" }).success).toBe(false);
  });

  it("exige syncSeq como string de dígitos", () => {
    expect(SyncChange.safeParse({ ...cambio, syncSeq: 12 }).success).toBe(false);
  });

  it("acepta una respuesta vacía que conserva el cursor", () => {
    const vacia = { changes: [], nextCursor: "7", hasMore: false };
    expect(SyncChangesResponse.safeParse(vacia).success).toBe(true);
  });

  it("rechaza una respuesta sin hasMore", () => {
    expect(SyncChangesResponse.safeParse({ changes: [cambio], nextCursor: "12" }).success).toBe(
      false,
    );
  });
});
