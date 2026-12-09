import { LogOp } from "@coachlink/contracts";
import { describe, expect, it } from "vitest";
import { camposDistintos, contenidoGuardado, contenidoRecibido } from "../src/sync-content.js";

const OTRA = "33333333-3333-4333-8333-333333333333";

function recibida(cambios: Record<string, unknown> = {}) {
  return LogOp.parse({
    deviceOpId: "00000000-0000-4000-8000-000000000001",
    exercise: "press banca",
    reps: 8,
    weightKg: 62.5,
    performedAt: "2026-12-04T10:00:00-05:00",
    ...cambios,
  });
}

/** Una fila tal como la entrega la base: numeric como texto y timestamptz como Date. */
function guardada(cambios: Record<string, unknown> = {}) {
  return {
    exercise: "press banca",
    reps: 8,
    weight_kg: "62.50",
    performed_at: new Date("2026-12-04T15:00:00.000Z"),
    corrects_device_op_id: null,
    ...cambios,
  };
}

describe("contenido normalizado de una operación (spec 004, C6)", () => {
  it("expresa el instante en UTC con milisegundos, sea cual sea el desfase recibido", () => {
    const iguales = [
      "2026-12-04T10:00:00-05:00",
      "2026-12-04T15:00:00Z",
      "2026-12-04T15:00:00+00:00",
      "2026-12-04T15:00:00.000Z",
      "2026-12-04T17:00:00+02:00",
    ];
    for (const performedAt of iguales) {
      expect(contenidoRecibido(recibida({ performedAt })).performedAt).toBe(
        "2026-12-04T15:00:00.000Z",
      );
    }
  });

  it("trunca a milisegundos, igual que lo que se guarda (decisión tras el experimento)", () => {
    const contenido = contenidoRecibido(recibida({ performedAt: "2026-12-04T15:00:00.123456Z" }));

    expect(contenido.performedAt).toBe("2026-12-04T15:00:00.123Z");
  });

  it("lleva el peso a centésimas: el ruido de coma flotante no cuenta como diferencia", () => {
    expect(contenidoRecibido(recibida({ weightKg: 62.50000000000001 })).weightKg).toBe(62.5);
    expect(contenidoRecibido(recibida({ weightKg: 0.07 })).weightKg).toBe(0.07);
    expect(contenidoRecibido(recibida({ weightKg: 9999.99 })).weightKg).toBe(9999.99);
  });

  it("convierte el numeric de la base (texto) a número", () => {
    expect(contenidoGuardado(guardada({ weight_kg: "62.50" })).weightKg).toBe(62.5);
    expect(contenidoGuardado(guardada({ weight_kg: "0.01" })).weightKg).toBe(0.01);
  });

  it("una fila guardada y la misma operación recibida tienen el mismo contenido", () => {
    expect(camposDistintos(contenidoGuardado(guardada()), contenidoRecibido(recibida()))).toEqual(
      [],
    );
  });

  it("correctsDeviceOpId ausente y null son lo mismo", () => {
    const sinCampo = contenidoRecibido(recibida());
    const conNull = contenidoRecibido(recibida({ correctsDeviceOpId: null }));

    expect(sinCampo.correctsDeviceOpId).toBeNull();
    expect(camposDistintos(sinCampo, conNull)).toEqual([]);
  });
});

describe("camposDistintos (spec 004, C4)", () => {
  const base = contenidoGuardado(guardada());

  it.each([
    ["exercise", { exercise: "sentadilla" }],
    ["reps", { reps: 9 }],
    ["weightKg", { weightKg: 70 }],
    ["performedAt", { performedAt: "2026-12-04T11:00:00-05:00" }],
    ["correctsDeviceOpId", { correctsDeviceOpId: OTRA }],
  ])("detecta que solo cambia %s", (campo, cambios) => {
    expect(camposDistintos(base, contenidoRecibido(recibida(cambios)))).toEqual([campo]);
  });

  it("lista varios campos en el orden del contrato", () => {
    const distinta = recibida({ correctsDeviceOpId: OTRA, weightKg: 70, exercise: "x" });

    expect(camposDistintos(base, contenidoRecibido(distinta))).toEqual([
      "exercise",
      "weightKg",
      "correctsDeviceOpId",
    ]);
  });

  it("exercise se compara exacto: mayúsculas y espacios cuentan", () => {
    expect(camposDistintos(base, contenidoRecibido(recibida({ exercise: "Press banca" })))).toEqual(
      ["exercise"],
    );
    expect(
      camposDistintos(base, contenidoRecibido(recibida({ exercise: "press banca " }))),
    ).toEqual(["exercise"]);
  });
});
