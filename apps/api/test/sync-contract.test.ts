import { SyncPushRequest } from "@coachlink/contracts";
import { describe, expect, it } from "vitest";

function op(cambios: Record<string, unknown> = {}) {
  return {
    deviceOpId: "22222222-2222-4222-8222-222222222222",
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T10:00:00-05:00",
    ...cambios,
  };
}

function aceptado(cuerpo: unknown): boolean {
  return SyncPushRequest.safeParse(cuerpo).success;
}

describe("contrato de POST /clients/:clientId/logs (C3, C9)", () => {
  it("acepta un lote válido, con zona horaria o en UTC", () => {
    expect(aceptado({ ops: [op()] })).toBe(true);
    expect(aceptado({ ops: [op({ performedAt: "2026-12-04T15:00:00Z" })] })).toBe(true);
  });

  it("acepta un lote de 100 operaciones", () => {
    expect(aceptado({ ops: Array.from({ length: 100 }, () => op()) })).toBe(true);
  });

  it.each([
    ["un cuerpo sin ops", {}],
    ["un lote vacío", { ops: [] }],
    ["un lote de 101 operaciones", { ops: Array.from({ length: 101 }, () => op()) }],
    ["un deviceOpId que no es uuid", { ops: [op({ deviceOpId: "abc" })] }],
    ["un ejercicio vacío", { ops: [op({ exercise: "" })] }],
    ["un ejercicio de 101 caracteres", { ops: [op({ exercise: "x".repeat(101) })] }],
    ["reps en 0", { ops: [op({ reps: 0 })] }],
    ["reps en 1001", { ops: [op({ reps: 1001 })] }],
    ["reps decimales", { ops: [op({ reps: 1.5 })] }],
    ["un peso negativo", { ops: [op({ weightKg: -1 })] }],
    ["un peso de 10000", { ops: [op({ weightKg: 10000 })] }],
    ["un peso como texto", { ops: [op({ weightKg: "62.5" })] }],
    ["una fecha sin zona horaria", { ops: [op({ performedAt: "2026-12-04T10:00:00" })] }],
    ["una fecha que no es fecha", { ops: [op({ performedAt: "ayer" })] }],
  ])("rechaza %s", (_nombre, cuerpo) => {
    expect(aceptado(cuerpo)).toBe(false);
  });

  it("C9: acepta todo peso con dos decimales de 0 a 300 kg", () => {
    const rechazados: number[] = [];
    for (let centesimas = 0; centesimas <= 30_000; centesimas++) {
      const peso = centesimas / 100;
      if (!aceptado({ ops: [op({ weightKg: peso })] })) {
        rechazados.push(peso);
      }
    }
    expect(rechazados).toEqual([]);
  });

  it("C9: acepta los extremos 0.01 y 9999.99", () => {
    expect(aceptado({ ops: [op({ weightKg: 0.01 })] })).toBe(true);
    expect(aceptado({ ops: [op({ weightKg: 9999.99 })] })).toBe(true);
  });

  it.each([62.555, 62.501, 0.005, 0.001])(
    "C9: rechaza el peso %s (más de dos decimales)",
    (peso) => {
      expect(aceptado({ ops: [op({ weightKg: peso })] })).toBe(false);
    },
  );
});
