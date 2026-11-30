import { expect, it } from "vitest";

// En CI (REQUIRE_DB=1) las pruebas de base de datos no pueden omitirse en
// silencio: si falta DATABASE_URL, esta prueba falla y el job se pone en rojo.
it.runIf(process.env.REQUIRE_DB === "1")(
  "DATABASE_URL está definida cuando se exige base de datos",
  () => {
    expect(process.env.DATABASE_URL).toBeTruthy();
  },
);
