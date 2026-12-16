import { type Kysely, sql } from "kysely";

/**
 * Fase "expand" de la spec 005: solo crea tablas nuevas y no toca `workout_logs`. Los
 * `client_id` que ya hay guardados no tienen fila en `clients`, así que todavía no puede haber
 * clave foránea desde `workout_logs`; llegará en una fase posterior, cuando se decida qué hacer
 * con esos registros.
 *
 * `auth_user_id` es el `sub` del token (texto: no dependemos de que el proveedor use uuid). En
 * `clients` es nulo hasta que el cliente acepta la invitación y crea su cuenta; Postgres
 * permite varios nulos en una columna única. Que una misma identidad no sea entrenador y
 * cliente a la vez no se puede expresar con una restricción entre dos tablas: lo comprueba la
 * función de autorización, que ante la duda niega.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS trainers (
      id uuid PRIMARY KEY,
      auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT trainers_auth_user_id_unique UNIQUE (auth_user_id)
    )`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS clients (
      id uuid PRIMARY KEY,
      trainer_id uuid NOT NULL,
      auth_user_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT clients_auth_user_id_unique UNIQUE (auth_user_id),
      CONSTRAINT clients_trainer_fk FOREIGN KEY (trainer_id) REFERENCES trainers (id)
    )`.execute(db);
  // Postgres no indexa solo las columnas de una clave foránea.
  await sql`CREATE INDEX IF NOT EXISTS clients_trainer_idx ON clients (trainer_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS clients`.execute(db);
  await sql`DROP TABLE IF EXISTS trainers`.execute(db);
}
