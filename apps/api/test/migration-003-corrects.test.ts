import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const databaseUrl = process.env.DATABASE_URL;

const clientId = "11111111-1111-4111-8111-111111111111";
const otroCliente = "44444444-4444-4444-8444-444444444444";
const original = "55555555-5555-4555-8555-555555555555";
const correccion = "66666666-6666-4666-8666-666666666666";

describe.skipIf(!databaseUrl)("migración 003: corrects_device_op_id", () => {
  const database = createDatabase(databaseUrl ?? "", () => {});
  const { db } = database;

  // Destructivo: solo contra una base local o de CI, nunca contra la rama coachlink de Neon.
  beforeEach(async () => {
    await sql`DROP TABLE IF EXISTS workout_logs, kysely_migration, kysely_migration_lock`.execute(
      db,
    );
  });

  afterAll(async () => {
    await database.close();
  });

  /** Migra hasta una migración concreta (arriba o abajo) y comprueba que no hubo error. */
  async function migrarHasta(nombre: string) {
    const result = await createMigrator(db).migrateTo(nombre);
    expect(result.error).toBeUndefined();
    return result;
  }

  /** El INSERT tal como se escribía con el esquema de la 002: sin mencionar la columna nueva. */
  async function insertarComoEn002(cliente: string, deviceOpId: string): Promise<void> {
    await sql`
      INSERT INTO workout_logs
        (id, client_id, device_op_id, exercise, reps, weight_kg, performed_at)
      VALUES
        (gen_random_uuid(), ${cliente}, ${deviceOpId}, ${"press banca"}, ${8}, ${62.5}, now())`.execute(
      db,
    );
  }

  async function insertarCorreccion(
    cliente: string,
    deviceOpId: string,
    corrige: string,
  ): Promise<void> {
    await sql`
      INSERT INTO workout_logs
        (id, client_id, device_op_id, exercise, reps, weight_kg, performed_at, corrects_device_op_id)
      VALUES
        (gen_random_uuid(), ${cliente}, ${deviceOpId}, ${"press banca"}, ${10}, ${62.5}, now(), ${corrige})`.execute(
      db,
    );
  }

  /** Las columnas que existían antes de la 003, como texto, para compararlas antes y después. */
  async function leerFilasAnteriores() {
    const filas = await sql<Record<string, unknown>>`
      SELECT id, client_id, device_op_id, exercise, reps, weight_kg::text AS weight_kg,
             performed_at::text AS performed_at, updated_at::text AS updated_at,
             deleted_at::text AS deleted_at, sync_seq::text AS sync_seq
      FROM workout_logs ORDER BY sync_seq`.execute(db);
    return filas.rows;
  }

  it("C13: aplicar la 003 deja las filas existentes intactas, con corrects_device_op_id nulo", async () => {
    await migrarHasta("002_sync_seq");
    for (let i = 0; i < 3; i++) {
      await insertarComoEn002(clientId, randomUUID());
    }
    const antes = await leerFilasAnteriores();

    const result = await migrarHasta("003_corrects_device_op_id");

    expect(result.results?.map((r) => r.migrationName)).toEqual(["003_corrects_device_op_id"]);
    expect(await leerFilasAnteriores()).toEqual(antes);
    const nulos = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs WHERE corrects_device_op_id IS NULL`.execute(db);
    expect(nulos.rows[0]?.n).toBe(3);
  });

  it("C14: el INSERT de la 002, sin la columna nueva, sigue funcionando", async () => {
    await migrarHasta("003_corrects_device_op_id");

    await insertarComoEn002(clientId, original);
    await insertarComoEn002(clientId, correccion);

    const filas = await sql<{
      corrects_device_op_id: string | null;
    }>`SELECT corrects_device_op_id FROM workout_logs`.execute(db);
    expect(filas.rows).toHaveLength(2);
    expect(filas.rows.every((f) => f.corrects_device_op_id === null)).toBe(true);
  });

  it("la clave foránea acepta una corrección de una operación del mismo cliente", async () => {
    await migrarHasta("003_corrects_device_op_id");
    await insertarComoEn002(clientId, original);

    await insertarCorreccion(clientId, correccion, original);

    const fila = await sql<{
      corrects_device_op_id: string | null;
    }>`SELECT corrects_device_op_id FROM workout_logs WHERE device_op_id = ${correccion}`.execute(
      db,
    );
    expect(fila.rows[0]?.corrects_device_op_id).toBe(original);
  });

  it("la clave foránea rechaza una referencia a una operación que no existe", async () => {
    await migrarHasta("003_corrects_device_op_id");

    await expect(insertarCorreccion(clientId, correccion, original)).rejects.toMatchObject({
      code: "23503",
    });
  });

  it("la clave foránea rechaza una referencia a una operación de otro cliente", async () => {
    await migrarHasta("003_corrects_device_op_id");
    await insertarComoEn002(otroCliente, original);

    await expect(insertarCorreccion(clientId, correccion, original)).rejects.toMatchObject({
      code: "23503",
    });
  });

  it("el CHECK rechaza que una operación se corrija a sí misma", async () => {
    await migrarHasta("003_corrects_device_op_id");

    await expect(insertarCorreccion(clientId, original, original)).rejects.toMatchObject({
      code: "23514",
    });
  });

  it("revertir la 003 quita la columna y las restricciones sin tocar los datos", async () => {
    await migrarHasta("003_corrects_device_op_id");
    await insertarComoEn002(clientId, original);
    await insertarCorreccion(clientId, correccion, original);

    const result = await migrarHasta("002_sync_seq");

    expect(result.results?.map((r) => r.migrationName)).toEqual(["003_corrects_device_op_id"]);
    const columna = await sql`
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'workout_logs' AND column_name = 'corrects_device_op_id'`.execute(db);
    expect(columna.rows).toHaveLength(0);
    const restricciones = await sql`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'workout_logs'::regclass AND conname LIKE 'workout_logs_corrects%'`.execute(
      db,
    );
    expect(restricciones.rows).toHaveLength(0);
    const filas = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(db);
    expect(filas.rows[0]?.n).toBe(2);
  });
});
