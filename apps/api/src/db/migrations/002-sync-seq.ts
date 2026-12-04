import { type Kysely, sql } from "kysely";

/** Fase "expand": solo añade; el código anterior sigue funcionando sin conocer la columna. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE workout_logs ADD COLUMN IF NOT EXISTS sync_seq bigserial`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS workout_logs_client_seq_idx
      ON workout_logs (client_id, sync_seq)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX IF EXISTS workout_logs_client_seq_idx`.execute(db);
  await sql`ALTER TABLE workout_logs DROP COLUMN IF EXISTS sync_seq`.execute(db);
}
