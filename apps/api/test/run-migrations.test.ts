import { sql } from "kysely";
import type { MigrationProvider } from "kysely/migration";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/database.js";
import * as m001 from "../src/db/migrations/001-workout-logs.js";
import { createMigrator } from "../src/db/migrator.js";
import { runMigrations } from "../src/db/run-migrations.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;
/** Migraciones registradas, en orden. Al añadir una a migrator.ts, se añade aquí también. */
const todas = [
  "001_workout_logs",
  "002_sync_seq",
  "003_corrects_device_op_id",
  "004_trainers_clients",
  "005_invitations_client_contact",
];

describe.skipIf(!url)("runMigrations", () => {
  let database: Database;

  beforeAll(() => {
    database = createDatabase(url, noop);
  });
  afterAll(async () => {
    await database.close();
  });
  beforeEach(async () => {
    await sql`drop table if exists invitations, clients, trainers, workout_logs, temp_ok, kysely_migration, kysely_migration_lock`.execute(
      database.db,
    );
  });

  it("aplica todas las migraciones y una segunda ejecución no hace nada", async () => {
    const first = await runMigrations(createMigrator(database.db));
    const second = await runMigrations(createMigrator(database.db));
    expect(first).toEqual(todas);
    expect(second).toEqual([]);
  });

  it("C3: una migración rota lanza error y deshace lo que alcanzó a crear", async () => {
    const failing: MigrationProvider = {
      getMigrations: async () => ({
        "001_workout_logs": m001,
        "002_rota": {
          up: async (db) => {
            await sql`create table temp_ok (id int)`.execute(db);
            await sql`select * from tabla_que_no_existe`.execute(db);
          },
        },
      }),
    };
    await expect(runMigrations(createMigrator(database.db, failing))).rejects.toThrow(
      "falló la migración",
    );
    const { rows } = await sql<{
      t: string | null;
    }>`select to_regclass('temp_ok')::text as t`.execute(database.db);
    expect(rows[0]?.t).toBeNull();
  });

  it("C6: dos arranques simultáneos terminan bien y cada migración se aplica una sola vez", async () => {
    const other = createDatabase(url, noop);
    try {
      for (let round = 0; round < 5; round++) {
        await sql`drop table if exists workout_logs, kysely_migration, kysely_migration_lock`.execute(
          database.db,
        );
        const results = await Promise.allSettled([
          runMigrations(createMigrator(database.db)),
          runMigrations(createMigrator(other.db)),
        ]);
        expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
        const applied = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
        expect(applied).toEqual(todas);
      }
    } finally {
      await other.close();
    }
  });
});
