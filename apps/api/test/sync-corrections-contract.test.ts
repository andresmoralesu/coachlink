import { SyncConflictResponse, SyncPushRequest } from "@coachlink/contracts";
import { describe, expect, it } from "vitest";

const ID = "22222222-2222-4222-8222-222222222222";
const OTRO_ID = "33333333-3333-4333-8333-333333333333";

function op(cambios: Record<string, unknown> = {}) {
  return {
    deviceOpId: ID,
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T10:00:00-05:00",
    ...cambios,
  };
}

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

function conflicto(cambios: Record<string, unknown> = {}) {
  return {
    deviceOpId: ID,
    fields: ["reps"],
    stored: contenido(),
    received: contenido({ reps: 10 }),
    ...cambios,
  };
}

function cuerpo409(cambios: Record<string, unknown> = {}) {
  return { error: "device_op_conflict", conflicts: [conflicto()], ...cambios };
}

describe("contrato de correcciones: correctsDeviceOpId en el POST (spec 004)", () => {
  it("conserva el uuid de la operación corregida", () => {
    const lote = SyncPushRequest.parse({ ops: [op({ correctsDeviceOpId: OTRO_ID })] });
    expect(lote.ops[0]?.correctsDeviceOpId).toBe(OTRO_ID);
  });

  it("conserva null", () => {
    const lote = SyncPushRequest.parse({ ops: [op({ correctsDeviceOpId: null })] });
    expect(lote.ops[0]?.correctsDeviceOpId).toBeNull();
  });

  it("si falta, queda como null: ausente y null son equivalentes", () => {
    const lote = SyncPushRequest.parse({ ops: [op()] });
    expect(lote.ops[0]?.correctsDeviceOpId).toBeNull();
  });

  it.each([
    ["un texto que no es uuid", "abc"],
    ["un string vacío", ""],
    ["un número", 123],
  ])("rechaza %s", (_nombre, valor) => {
    expect(SyncPushRequest.safeParse({ ops: [op({ correctsDeviceOpId: valor })] }).success).toBe(
      false,
    );
  });
});

describe("contrato del 409 device_op_conflict (spec 004)", () => {
  function aceptado(cuerpo: unknown): boolean {
    return SyncConflictResponse.safeParse(cuerpo).success;
  }

  it("acepta un conflicto con un solo campo distinto", () => {
    expect(aceptado(cuerpo409())).toBe(true);
  });

  it("acepta varios conflictos y varios campos distintos", () => {
    const cuerpo = cuerpo409({
      conflicts: [
        conflicto({
          fields: ["reps", "weightKg"],
          received: contenido({ reps: 10, weightKg: 70 }),
        }),
        conflicto({ deviceOpId: OTRO_ID, fields: ["exercise"] }),
      ],
    });
    expect(aceptado(cuerpo)).toBe(true);
  });

  it("acepta correctsDeviceOpId con uuid en stored y en received", () => {
    const cuerpo = cuerpo409({
      conflicts: [
        conflicto({
          fields: ["correctsDeviceOpId"],
          stored: contenido({ correctsDeviceOpId: OTRO_ID }),
          received: contenido({ correctsDeviceOpId: null }),
        }),
      ],
    });
    expect(aceptado(cuerpo)).toBe(true);
  });

  it.each([
    ["otro código de error", cuerpo409({ error: "invalid_request" })],
    ["un cuerpo sin conflicts", { error: "device_op_conflict" }],
    ["conflicts vacío", cuerpo409({ conflicts: [] })],
    ["un conflicto sin fields", cuerpo409({ conflicts: [conflicto({ fields: undefined })] })],
    ["fields vacío", cuerpo409({ conflicts: [conflicto({ fields: [] })] })],
    [
      "un campo desconocido en fields",
      cuerpo409({ conflicts: [conflicto({ fields: ["syncSeq"] })] }),
    ],
    ["un deviceOpId que no es uuid", cuerpo409({ conflicts: [conflicto({ deviceOpId: "abc" })] })],
    ["un conflicto sin stored", cuerpo409({ conflicts: [conflicto({ stored: undefined })] })],
    ["un conflicto sin received", cuerpo409({ conflicts: [conflicto({ received: undefined })] })],
    [
      "un stored sin correctsDeviceOpId",
      cuerpo409({
        conflicts: [
          conflicto({
            stored: {
              exercise: "press banca",
              reps: 8,
              weightKg: 62.5,
              performedAt: "2026-12-04T15:00:00.000Z",
            },
          }),
        ],
      }),
    ],
    [
      "un stored con el peso como texto",
      cuerpo409({ conflicts: [conflicto({ stored: contenido({ weightKg: "62.5" }) })] }),
    ],
    [
      "un received con una fecha sin zona horaria",
      cuerpo409({
        conflicts: [conflicto({ received: contenido({ performedAt: "2026-12-04T10:00:00" }) })],
      }),
    ],
  ])("rechaza %s", (_nombre, cuerpo) => {
    expect(aceptado(cuerpo)).toBe(false);
  });
});

describe("una operación no puede corregirse a sí misma (spec 004, C9)", () => {
  it("rechaza correctsDeviceOpId igual al deviceOpId de la misma operación", () => {
    const resultado = SyncPushRequest.safeParse({ ops: [op({ correctsDeviceOpId: ID })] });

    expect(resultado.success).toBe(false);
  });

  it("señala el campo de la operación concreta dentro del lote", () => {
    const resultado = SyncPushRequest.safeParse({
      ops: [op(), op({ deviceOpId: OTRO_ID, correctsDeviceOpId: OTRO_ID })],
    });

    expect(resultado.success).toBe(false);
    expect(resultado.error?.issues.map((i) => i.path.join("."))).toEqual([
      "ops.1.correctsDeviceOpId",
    ]);
  });

  it("acepta una corrección que apunta a otra operación", () => {
    expect(SyncPushRequest.safeParse({ ops: [op({ correctsDeviceOpId: OTRO_ID })] }).success).toBe(
      true,
    );
  });
});
