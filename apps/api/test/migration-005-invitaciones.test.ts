import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

// Códigos de error de Postgres: 23503 clave foránea, 23505 unicidad, 23514 restricción CHECK.
const CLAVE_FORANEA = "23503";
const UNICIDAD = "23505";
const RESTRICCION_CHECK = "23514";

describe.skipIf(!url)("migración 005: invitaciones y datos del cliente (spec 006, PR A)", () => {
  let database: Database;

  beforeAll(async () => {
    database = createDatabase(url, noop);
    expect((await createMigrator(database.db).migrateToLatest()).error).toBeUndefined();
  });

  // Destructivo: solo contra una base local o de CI, nunca contra la rama coachlink de Neon.
  beforeEach(async () => {
    await sql`TRUNCATE trainers CASCADE`.execute(database.db);
  });

  afterAll(async () => {
    await database.close();
  });

  // Un hash sha-256 en hexadecimal: 64 caracteres, como el que guardará la API (spec 006, D3).
  const hashAleatorio = () => randomBytes(32).toString("hex");

  async function crearEntrenador() {
    const id = randomUUID();
    await sql`INSERT INTO trainers (id, auth_user_id) VALUES (${id}, ${randomUUID()})`.execute(
      database.db,
    );
    return id;
  }

  async function crearCliente(
    trainerId: string,
    datos: { name?: string | null; email?: string | null } = {},
  ) {
    const id = randomUUID();
    await sql`
      INSERT INTO clients (id, trainer_id, name, email)
      VALUES (${id}, ${trainerId}, ${datos.name ?? null}, ${datos.email ?? null})`.execute(
      database.db,
    );
    return id;
  }

  function insertarInvitacion(clientId: string, codeHash: string = hashAleatorio()) {
    return sql`
      INSERT INTO invitations (id, client_id, code_hash, expires_at)
      VALUES (${randomUUID()}, ${clientId}, ${codeHash}, now() + interval '7 days')`.execute(
      database.db,
    );
  }

  it("guarda nombre y correo del cliente, y los clientes anteriores siguen sin ellos", async () => {
    const trainerId = await crearEntrenador();
    await crearCliente(trainerId, { name: "Ana", email: "ana@example.com" });
    await crearCliente(trainerId);

    const { rows } = await sql<{ name: string | null; email: string | null }>`
      SELECT name, email FROM clients ORDER BY name NULLS LAST`.execute(database.db);

    expect(rows).toEqual([
      { name: "Ana", email: "ana@example.com" },
      { name: null, email: null },
    ]);
  });

  it("el nombre tiene entre 1 y 80 caracteres", async () => {
    const trainerId = await crearEntrenador();

    await crearCliente(trainerId, { name: "x".repeat(80) });
    await expect(crearCliente(trainerId, { name: "" })).rejects.toMatchObject({
      code: RESTRICCION_CHECK,
      constraint: "clients_name_length",
    });
    await expect(crearCliente(trainerId, { name: "x".repeat(81) })).rejects.toMatchObject({
      code: RESTRICCION_CHECK,
      constraint: "clients_name_length",
    });
  });

  it("el correo se guarda en minúsculas", async () => {
    const trainerId = await crearEntrenador();

    await expect(crearCliente(trainerId, { email: "Ana@Example.com" })).rejects.toMatchObject({
      code: RESTRICCION_CHECK,
      constraint: "clients_email_lowercase",
    });
  });

  it("una invitación guarda el hash y su caducidad, y nace sin usar", async () => {
    const clientId = await crearCliente(await crearEntrenador());
    const codeHash = hashAleatorio();
    await insertarInvitacion(clientId, codeHash);

    const { rows } = await sql<{ code_hash: string; usada: boolean; caduca_en_el_futuro: boolean }>`
      SELECT code_hash, used_at IS NOT NULL AS usada, expires_at > created_at AS caduca_en_el_futuro
      FROM invitations WHERE client_id = ${clientId}`.execute(database.db);

    expect(rows).toEqual([{ code_hash: codeHash, usada: false, caduca_en_el_futuro: true }]);
  });

  it("dos invitaciones no pueden compartir hash", async () => {
    const clientId = await crearCliente(await crearEntrenador());
    const codeHash = hashAleatorio();
    await insertarInvitacion(clientId, codeHash);

    await expect(insertarInvitacion(clientId, codeHash)).rejects.toMatchObject({
      code: UNICIDAD,
      constraint: "invitations_code_hash_unique",
    });
  });

  it("solo se guarda un hash sha-256, nunca el código en claro", async () => {
    const clientId = await crearCliente(await crearEntrenador());

    await expect(insertarInvitacion(clientId, "ABCD-1234-codigo")).rejects.toMatchObject({
      code: RESTRICCION_CHECK,
      constraint: "invitations_code_hash_format",
    });
  });

  it("el cliente de una invitación tiene que existir", async () => {
    await expect(insertarInvitacion(randomUUID())).rejects.toMatchObject({
      code: CLAVE_FORANEA,
      constraint: "invitations_client_fk",
    });
  });

  it("no se puede borrar un cliente que todavía tiene invitaciones", async () => {
    const clientId = await crearCliente(await crearEntrenador());
    await insertarInvitacion(clientId);

    const intento = sql`DELETE FROM clients WHERE id = ${clientId}`.execute(database.db);

    await expect(intento).rejects.toMatchObject({
      code: CLAVE_FORANEA,
      constraint: "invitations_client_fk",
    });
  });

  it("indexa invitations por cliente, para borrar las pendientes al reemitir", async () => {
    const { rows } = await sql<{ indexname: string }>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'invitations' AND indexname = 'invitations_client_idx'`.execute(
      database.db,
    );

    expect(rows).toHaveLength(1);
  });

  it("se puede deshacer y rehacer, y deshacer no toca entrenadores ni clientes", async () => {
    const migrator = createMigrator(database.db);
    const estado = () =>
      sql<{ invitaciones: string | null; clientes: string | null; columnas: string }>`
        SELECT to_regclass('invitations')::text AS invitaciones,
               to_regclass('clients')::text AS clientes,
               (SELECT count(*) FROM information_schema.columns
                WHERE table_name = 'clients' AND column_name IN ('name', 'email')) AS columnas`.execute(
        database.db,
      );

    expect((await estado()).rows).toEqual([
      { invitaciones: "invitations", clientes: "clients", columnas: "2" },
    ]);

    expect((await migrator.migrateDown()).error).toBeUndefined();
    expect((await estado()).rows).toEqual([
      { invitaciones: null, clientes: "clients", columnas: "0" },
    ]);

    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    const clientId = await crearCliente(await crearEntrenador(), { name: "Ana" });
    await insertarInvitacion(clientId);
  });
});
