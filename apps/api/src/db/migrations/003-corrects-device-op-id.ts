import { type Kysely, sql } from "kysely";

/**
 * Fase "expand": solo añade; el código anterior sigue funcionando sin conocer la columna.
 * `corrects_device_op_id` es el deviceOpId de la operación que esta corrige. La clave foránea
 * compuesta garantiza que existe y es del mismo cliente; con la columna nula no se evalúa.
 * El CHECK cubre el caso que la clave foránea no impide: una fila que se referencia a sí misma.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE workout_logs ADD COLUMN IF NOT EXISTS corrects_device_op_id uuid`.execute(
    db,
  );
  await sql`
    ALTER TABLE workout_logs
      ADD CONSTRAINT workout_logs_corrects_fk
      FOREIGN KEY (client_id, corrects_device_op_id)
      REFERENCES workout_logs (client_id, device_op_id)`.execute(db);
  await sql`
    ALTER TABLE workout_logs
      ADD CONSTRAINT workout_logs_corrects_not_self
      CHECK (corrects_device_op_id IS DISTINCT FROM device_op_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE workout_logs DROP CONSTRAINT IF EXISTS workout_logs_corrects_not_self`.execute(
    db,
  );
  await sql`ALTER TABLE workout_logs DROP CONSTRAINT IF EXISTS workout_logs_corrects_fk`.execute(
    db,
  );
  await sql`ALTER TABLE workout_logs DROP COLUMN IF EXISTS corrects_device_op_id`.execute(db);
}
