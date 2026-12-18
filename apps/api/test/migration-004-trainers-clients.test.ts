import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

// Códigos de error de Postgres: 23502 not null, 23503 clave foránea, 23505 unicidad.
const NOT_NULL = "23502";
const CLAVE_FORANEA = "23503";
const UNICIDAD = "23505";

describe.skipIf(!url)("migración 004: entrenadores y clientes (spec 005, PR D)", () => {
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

  async function crearEntrenador(authUserId: string = randomUUID()) {
    const id = randomUUID();
    await sql`INSERT INTO trainers (id, auth_user_id) VALUES (${id}, ${authUserId})`.execute(
      database.db,
    );
    return id;
  }

  function insertarCliente(trainerId: string | null, authUserId: string | null = null) {
    return sql`
      INSERT INTO clients (id, trainer_id, auth_user_id)
      VALUES (${randomUUID()}, ${trainerId}, ${authUserId})`.execute(database.db);
  }

  it("guarda un entrenador y un cliente que le pertenece", async () => {
    const trainerId = await crearEntrenador("usuario-entrenador");
    await insertarCliente(trainerId, "usuario-cliente");

    const { rows } = await sql<{ entrenador: string; cliente: string }>`
      SELECT t.auth_user_id AS entrenador, c.auth_user_id AS cliente
      FROM clients c JOIN trainers t ON t.id = c.trainer_id`.execute(database.db);

    expect(rows).toEqual([{ entrenador: "usuario-entrenador", cliente: "usuario-cliente" }]);
  });

  it("un entrenador exige identidad de autenticación", async () => {
    const intento = sql`INSERT INTO trainers (id) VALUES (${randomUUID()})`.execute(database.db);

    await expect(intento).rejects.toMatchObject({ code: NOT_NULL });
  });

  it("dos entrenadores no pueden compartir identidad", async () => {
    await crearEntrenador("misma-identidad");

    await expect(crearEntrenador("misma-identidad")).rejects.toMatchObject({
      code: UNICIDAD,
      constraint: "trainers_auth_user_id_unique",
    });
  });

  it("dos clientes no pueden compartir identidad", async () => {
    const trainerId = await crearEntrenador();
    await insertarCliente(trainerId, "misma-identidad");

    await expect(insertarCliente(trainerId, "misma-identidad")).rejects.toMatchObject({
      code: UNICIDAD,
      constraint: "clients_auth_user_id_unique",
    });
  });

  it("varios clientes que aún no tienen cuenta (identidad nula) pueden convivir", async () => {
    const trainerId = await crearEntrenador();

    await insertarCliente(trainerId, null);
    await insertarCliente(trainerId, null);

    const { rows } = await sql<{ total: string }>`SELECT count(*) AS total FROM clients`.execute(
      database.db,
    );
    expect(rows[0]?.total).toBe("2");
  });

  it("un cliente exige entrenador", async () => {
    await expect(insertarCliente(null)).rejects.toMatchObject({ code: NOT_NULL });
  });

  it("el entrenador de un cliente tiene que existir", async () => {
    await expect(insertarCliente(randomUUID())).rejects.toMatchObject({
      code: CLAVE_FORANEA,
      constraint: "clients_trainer_fk",
    });
  });

  it("no se puede borrar un entrenador que todavía tiene clientes", async () => {
    const trainerId = await crearEntrenador();
    await insertarCliente(trainerId);

    const intento = sql`DELETE FROM trainers WHERE id = ${trainerId}`.execute(database.db);

    await expect(intento).rejects.toMatchObject({
      code: CLAVE_FORANEA,
      constraint: "clients_trainer_fk",
    });
  });

  it("indexa clients por entrenador, para listar los clientes de uno", async () => {
    const { rows } = await sql<{ indexname: string }>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'clients' AND indexname = 'clients_trainer_idx'`.execute(database.db);

    expect(rows).toHaveLength(1);
  });

  it("fase expand: workout_logs sigue aceptando un client_id que no está en clients", async () => {
    const clienteSinFila = randomUUID();

    await sql`
      INSERT INTO workout_logs (id, client_id, device_op_id, exercise, reps, weight_kg, performed_at)
      VALUES (${randomUUID()}, ${clienteSinFila}, ${randomUUID()}, 'press banca', 8, 60,
              '2026-12-16T10:00:00-05:00')`.execute(database.db);

    await sql`DELETE FROM workout_logs WHERE client_id = ${clienteSinFila}`.execute(database.db);
  });

  it("se puede deshacer y rehacer", async () => {
    const migrator = createMigrator(database.db);

    expect((await migrator.migrateTo("003_corrects_device_op_id")).error).toBeUndefined();
    const { rows: tras } = await sql<{ trainers: string | null; clients: string | null }>`
      SELECT to_regclass('trainers')::text AS trainers, to_regclass('clients')::text AS clients`.execute(
      database.db,
    );
    expect(tras).toEqual([{ trainers: null, clients: null }]);

    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    await crearEntrenador();
  });
});
