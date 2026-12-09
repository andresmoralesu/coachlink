import { sql } from "kysely";
import type { MigrationProvider } from "kysely/migration";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import * as m001 from "../src/db/migrations/001-workout-logs.js";
import { createMigrator } from "../src/db/migrator.js";

const databaseUrl = process.env.DATABASE_URL;

/** Proveedor con solo la 001: reproduce el estado de producción antes de la 002. */
const only001: MigrationProvider = {
  getMigrations: async () => ({ "001_workout_logs": m001 }),
};

const clientId = "11111111-1111-4111-8111-111111111111";

describe.skipIf(!databaseUrl)("migración 002: sync_seq", () => {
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

  /** El INSERT tal como se podía escribir con el esquema de la 001: sin mencionar sync_seq. */
  async function insertarComoEn001(): Promise<void> {
    await sql`
      INSERT INTO workout_logs
        (id, client_id, device_op_id, exercise, reps, weight_kg, performed_at)
      VALUES
        (gen_random_uuid(), ${clientId}, gen_random_uuid(), ${"press banca"}, ${8}, ${62.5}, now())`.execute(
      db,
    );
  }

  it("C1: da un sync_seq distinto a las filas que ya existían", async () => {
    expect((await createMigrator(db, only001).migrateToLatest()).error).toBeUndefined();
    for (let i = 0; i < 3; i++) {
      await insertarComoEn001();
    }

    // Hasta la 002 y no hasta la última: las migraciones posteriores tienen su propio test.
    const result = await createMigrator(db).migrateTo("002_sync_seq");

    expect(result.error).toBeUndefined();
    expect(result.results?.map((r) => r.migrationName)).toEqual(["002_sync_seq"]);
    const rows = await sql<{
      sync_seq: string | null;
    }>`SELECT sync_seq FROM workout_logs`.execute(db);
    const valores = rows.rows.map((r) => r.sync_seq);
    expect(valores).toHaveLength(3);
    expect(valores.every((v) => v !== null)).toBe(true);
    expect(new Set(valores).size).toBe(3);
  });

  it("C2: el INSERT con las columnas de la 001 sigue funcionando y recibe sync_seq", async () => {
    expect((await createMigrator(db).migrateToLatest()).error).toBeUndefined();

    await insertarComoEn001();
    await insertarComoEn001();

    const rows = await sql<{
      sync_seq: string;
    }>`SELECT sync_seq FROM workout_logs ORDER BY sync_seq`.execute(db);
    expect(rows.rows).toHaveLength(2);
    const [a, b] = rows.rows.map((r) => BigInt(r.sync_seq));
    expect((a ?? 0n) < (b ?? 0n)).toBe(true);
  });

  it("la imagen anterior (solo 001) no migra contra una base con la 002 ya aplicada", async () => {
    expect((await createMigrator(db).migrateTo("002_sync_seq")).error).toBeUndefined();

    const result = await createMigrator(db, only001).migrateToLatest();

    expect(result.error).toBeDefined();
    expect(String(result.error)).toContain("002_sync_seq");
  });

  it("revertir la 002 quita la columna y el índice sin tocar los datos", async () => {
    expect((await createMigrator(db).migrateTo("002_sync_seq")).error).toBeUndefined();
    await insertarComoEn001();

    expect((await createMigrator(db).migrateDown()).error).toBeUndefined();

    const columna = await sql`
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'workout_logs' AND column_name = 'sync_seq'`.execute(db);
    expect(columna.rows).toHaveLength(0);
    const indice = await sql<{
      t: string | null;
    }>`SELECT to_regclass('workout_logs_client_seq_idx')::text AS t`.execute(db);
    expect(indice.rows[0]?.t).toBeNull();
    const filas = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(db);
    expect(filas.rows[0]?.n).toBe(1);
  });
});
