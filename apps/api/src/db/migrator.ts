import type { Kysely } from "kysely";
import { type MigrationProvider, Migrator } from "kysely/migration";
import * as m001 from "./migrations/001-workout-logs.js";
import * as m002 from "./migrations/002-sync-seq.js";
import * as m003 from "./migrations/003-corrects-device-op-id.js";
import * as m004 from "./migrations/004-trainers-clients.js";
import * as m005 from "./migrations/005-invitations-client-contact.js";
import type { DatabaseSchema } from "./schema.js";

/** Registro estático: cada migración nueva se añade aquí, en orden. */
const migrations: MigrationProvider = {
  getMigrations: async () => ({
    "001_workout_logs": m001,
    "002_sync_seq": m002,
    "003_corrects_device_op_id": m003,
    "004_trainers_clients": m004,
    "005_invitations_client_contact": m005,
  }),
};

export function createMigrator(
  db: Kysely<DatabaseSchema>,
  provider: MigrationProvider = migrations,
): Migrator {
  return new Migrator({ db, provider });
}
