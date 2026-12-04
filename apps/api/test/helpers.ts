import type { Database } from "../src/database.js";

/** Un `db` que revienta si alguien lo usa: para tests de rutas que no deben tocar la base. */
export const dbNoUsada = new Proxy(
  {},
  {
    get() {
      throw new Error("este test no debe usar la base de datos");
    },
  },
) as Database["db"];
