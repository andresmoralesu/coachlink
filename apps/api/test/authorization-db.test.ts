import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { autorizar, entrenadorDelCliente, resolverPerfil } from "../src/authorization-db.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

describe.skipIf(!url)("autorización contra la base de datos (spec 005, PR E)", () => {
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

  async function crearCliente(trainerId: string, authUserId: string | null = randomUUID()) {
    const id = randomUUID();
    await sql`INSERT INTO clients (id, trainer_id, auth_user_id)
      VALUES (${id}, ${trainerId}, ${authUserId})`.execute(database.db);
    return id;
  }

  describe("resolverPerfil", () => {
    it("un sub que está en trainers es un entrenador, con su id", async () => {
      const trainerId = await crearEntrenador("sub-entrenador");

      expect(await resolverPerfil(database.db, "sub-entrenador")).toEqual({
        tipo: "entrenador",
        trainerId,
      });
    });

    it("un sub que está en clients es un cliente, con su id", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId, "sub-cliente");

      expect(await resolverPerfil(database.db, "sub-cliente")).toEqual({
        tipo: "cliente",
        clientId,
      });
    });

    it("un sub que no está en ninguna tabla es desconocido", async () => {
      await crearEntrenador("otro-sub");

      expect(await resolverPerfil(database.db, "sub-que-no-existe")).toEqual({
        tipo: "desconocido",
      });
    });

    it("un sub que está en las dos tablas es ambiguo", async () => {
      const trainerId = await crearEntrenador("sub-doble");
      await crearCliente(trainerId, "sub-doble");

      expect(await resolverPerfil(database.db, "sub-doble")).toEqual({ tipo: "ambiguo" });
    });

    it("busca por auth_user_id, no por el id interno", async () => {
      const trainerId = await crearEntrenador("sub-entrenador");
      const clientId = await crearCliente(trainerId, "sub-cliente");

      expect(await resolverPerfil(database.db, trainerId)).toEqual({ tipo: "desconocido" });
      expect(await resolverPerfil(database.db, clientId)).toEqual({ tipo: "desconocido" });
    });

    it("un cliente sin cuenta todavía no coincide con ningún sub", async () => {
      const trainerId = await crearEntrenador();
      await crearCliente(trainerId, null);

      expect(await resolverPerfil(database.db, "cualquier-sub")).toEqual({ tipo: "desconocido" });
    });
  });

  describe("entrenadorDelCliente", () => {
    it("devuelve el id del entrenador del cliente", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId);

      expect(await entrenadorDelCliente(database.db, clientId)).toBe(trainerId);
    });

    it("devuelve null si el cliente no existe", async () => {
      await crearEntrenador();

      expect(await entrenadorDelCliente(database.db, randomUUID())).toBeNull();
    });

    it("distingue entre clientes de entrenadores distintos", async () => {
      const entrenadorA = await crearEntrenador();
      const entrenadorB = await crearEntrenador();
      const clienteDeA = await crearCliente(entrenadorA);
      const clienteDeB = await crearCliente(entrenadorB);

      expect(await entrenadorDelCliente(database.db, clienteDeA)).toBe(entrenadorA);
      expect(await entrenadorDelCliente(database.db, clienteDeB)).toBe(entrenadorB);
    });
  });

  describe("autorizar", () => {
    it("un cliente registra y lee en lo suyo, y en lo de otro no", async () => {
      const trainerId = await crearEntrenador();
      const propio = await crearCliente(trainerId, "sub-a");
      const ajeno = await crearCliente(trainerId, "sub-b");

      for (const accion of ["registrar-entrenamiento", "leer-entrenamientos"] as const) {
        expect(await autorizar(database.db, { sub: "sub-a", accion, clientId: propio })).toBe(true);
        expect(await autorizar(database.db, { sub: "sub-a", accion, clientId: ajeno })).toBe(false);
      }
    });

    it("un entrenador lee los registros de su cliente", async () => {
      const trainerId = await crearEntrenador("sub-entrenador");
      const clientId = await crearCliente(trainerId);

      expect(
        await autorizar(database.db, {
          sub: "sub-entrenador",
          accion: "leer-entrenamientos",
          clientId,
        }),
      ).toBe(true);
    });

    it("un entrenador no lee los registros del cliente de otro entrenador", async () => {
      await crearEntrenador("sub-entrenador-a");
      const otro = await crearEntrenador("sub-entrenador-b");
      const clienteDeOtro = await crearCliente(otro);

      expect(
        await autorizar(database.db, {
          sub: "sub-entrenador-a",
          accion: "leer-entrenamientos",
          clientId: clienteDeOtro,
        }),
      ).toBe(false);
    });

    it("un entrenador no registra, ni siquiera en su cliente", async () => {
      const trainerId = await crearEntrenador("sub-entrenador");
      const clientId = await crearCliente(trainerId);

      expect(
        await autorizar(database.db, {
          sub: "sub-entrenador",
          accion: "registrar-entrenamiento",
          clientId,
        }),
      ).toBe(false);
    });

    it("un cliente que no existe se niega, igual que uno ajeno", async () => {
      await crearEntrenador("sub-entrenador");

      expect(
        await autorizar(database.db, {
          sub: "sub-entrenador",
          accion: "leer-entrenamientos",
          clientId: randomUUID(),
        }),
      ).toBe(false);
    });

    it("un sub desconocido no puede nada", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId);

      for (const accion of ["registrar-entrenamiento", "leer-entrenamientos"] as const) {
        expect(await autorizar(database.db, { sub: "nadie", accion, clientId })).toBe(false);
      }
    });

    it("un sub que es entrenador y cliente a la vez no puede nada", async () => {
      const trainerId = await crearEntrenador("sub-doble");
      const clientId = await crearCliente(trainerId, "sub-doble");

      for (const accion of ["registrar-entrenamiento", "leer-entrenamientos"] as const) {
        expect(await autorizar(database.db, { sub: "sub-doble", accion, clientId })).toBe(false);
      }
    });
  });
});
