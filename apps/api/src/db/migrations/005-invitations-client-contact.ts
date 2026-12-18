import { type Kysely, sql } from "kysely";

/**
 * Fase "expand" de la spec 006: añade columnas nullable a `clients` y una tabla nueva. No toca
 * `workout_logs` ni cambia nada de lo que ya hay.
 *
 * `name` y `email` son nulos en los clientes que ya existen (los creados a mano); la API los
 * exigirá o no según su propia validación. Las restricciones CHECK son una segunda defensa: el
 * nombre tiene entre 1 y 80 caracteres y el correo se guarda en minúsculas.
 *
 * `invitations` guarda solo el hash sha-256 del código (64 caracteres hexadecimales en
 * minúscula), nunca el código: si se filtra la base, los códigos no sirven. La restricción de
 * formato impide que un error de programación guarde un código en claro. Las claves foráneas no
 * tienen borrado en cascada, igual que en la migración 004: borrar un cliente con invitaciones
 * es un error que hay que resolver a propósito.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS name text`.execute(db);
  await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS email text`.execute(db);
  // Postgres no tiene ADD CONSTRAINT IF NOT EXISTS: se quita y se vuelve a poner en la misma
  // sentencia para que la migración se pueda repetir, como las anteriores.
  await sql`
    ALTER TABLE clients
      DROP CONSTRAINT IF EXISTS clients_name_length,
      ADD CONSTRAINT clients_name_length
        CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 80)`.execute(db);
  await sql`
    ALTER TABLE clients
      DROP CONSTRAINT IF EXISTS clients_email_lowercase,
      ADD CONSTRAINT clients_email_lowercase
        CHECK (email IS NULL OR email = lower(email))`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS invitations (
      id uuid PRIMARY KEY,
      client_id uuid NOT NULL,
      code_hash text NOT NULL,
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT invitations_code_hash_unique UNIQUE (code_hash),
      CONSTRAINT invitations_code_hash_format CHECK (code_hash ~ '^[0-9a-f]{64}$'),
      CONSTRAINT invitations_client_fk FOREIGN KEY (client_id) REFERENCES clients (id)
    )`.execute(db);
  // Postgres no indexa solo las columnas de una clave foránea.
  await sql`CREATE INDEX IF NOT EXISTS invitations_client_idx ON invitations (client_id)`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS invitations`.execute(db);
  await sql`ALTER TABLE clients DROP CONSTRAINT IF EXISTS clients_email_lowercase`.execute(db);
  await sql`ALTER TABLE clients DROP CONSTRAINT IF EXISTS clients_name_length`.execute(db);
  await sql`ALTER TABLE clients DROP COLUMN IF EXISTS email`.execute(db);
  await sql`ALTER TABLE clients DROP COLUMN IF EXISTS name`.execute(db);
}
