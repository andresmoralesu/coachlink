import { sql } from "kysely";
import { NO_MIGRATIONS } from "kysely/migration";
import { afterAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("migraciones con Kysely", () => {
  const database = createDatabase(databaseUrl ?? "", () => {});
  const { db } = database;

  afterAll(async () => {
    await database.close();
  });

  it("aplica dos veces sin error, revierte y reaplica", async () => {
    const migrator = createMigrator(db);
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    // Revierte todas, sean cuantas sean: migrateDown() solo deshace la última.
    expect((await migrator.migrateTo(NO_MIGRATIONS)).error).toBeUndefined();
    const gone = await sql<{
      t: string | null;
    }>`SELECT to_regclass('workout_logs')::text AS t`.execute(db);
    expect(gone.rows[0]?.t).toBeNull();
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    const back = await sql<{
      t: string | null;
    }>`SELECT to_regclass('workout_logs')::text AS t`.execute(db);
    expect(back.rows[0]?.t).not.toBeNull();
  });

  it("deja la tabla lista para leer con el cliente tipado", async () => {
    expect((await createMigrator(db).migrateToLatest()).error).toBeUndefined();
    const rows = await db.selectFrom("workout_logs").selectAll().limit(1).execute();
    expect(Array.isArray(rows)).toBe(true);
  });
});
