import type { Kysely } from "kysely";
import { type MigrationProvider, Migrator } from "kysely/migration";
import * as m001 from "./migrations/001-workout-logs.js";
import type { DatabaseSchema } from "./schema.js";

/** Registro estático: cada migración nueva se añade aquí, en orden. */
const migrations: MigrationProvider = {
  getMigrations: async () => ({ "001_workout_logs": m001 }),
};

export function createMigrator(
  db: Kysely<DatabaseSchema>,
  provider: MigrationProvider = migrations,
): Migrator {
  return new Migrator({ db, provider });
}
