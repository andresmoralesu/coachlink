import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  crearClienteConInvitacion,
  hacerseEntrenador,
  reemitirInvitacion,
} from "../src/cuentas-db.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";
import { hashCodigo } from "../src/invitaciones.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;
const ahora = new Date("2026-12-18T12:00:00.000Z");
// Literal a propósito: si se calculara con la constante del código, cambiarla no rompería nada.
const venceEn = new Date("2026-12-25T12:00:00.000Z");

describe.skipIf(!url)("operaciones de cuenta del entrenador (spec 006, PR C1)", () => {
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

  async function crearCliente(trainerId: string, authUserId: string | null = null) {
    const id = randomUUID();
    await sql`INSERT INTO clients (id, trainer_id, auth_user_id, name)
      VALUES (${id}, ${trainerId}, ${authUserId}, 'Ana')`.execute(database.db);
    return id;
  }

  const contar = async (tabla: "trainers" | "clients" | "invitations") =>
    (await database.db.selectFrom(tabla).select("id").execute()).length;

  describe("hacerseEntrenador", () => {
    it("una cuenta sin perfil queda como entrenador", async () => {
      const resultado = await hacerseEntrenador(database.db, "sub-nuevo");

      expect(resultado.resultado).toBe("creado");
      const fila = await database.db
        .selectFrom("trainers")
        .select(["id", "auth_user_id"])
        .execute();
      expect(fila).toHaveLength(1);
      expect(fila[0]?.auth_user_id).toBe("sub-nuevo");
      expect(resultado).toEqual({ resultado: "creado", trainerId: fila[0]?.id });
    });

    it("repetir la llamada devuelve el mismo entrenador y no crea otro", async () => {
      const primera = await hacerseEntrenador(database.db, "sub-repetido");
      const segunda = await hacerseEntrenador(database.db, "sub-repetido");

      expect(primera.resultado).toBe("creado");
      expect(segunda.resultado).toBe("existente");
      expect(segunda).toEqual({
        resultado: "existente",
        trainerId: primera.resultado === "creado" ? primera.trainerId : "",
      });
      expect(await contar("trainers")).toBe(1);
    });

    it("una cuenta que ya es cliente no se convierte en entrenador", async () => {
      const dueno = await crearEntrenador();
      await crearCliente(dueno, "sub-cliente");

      const resultado = await hacerseEntrenador(database.db, "sub-cliente");

      expect(resultado).toEqual({ resultado: "ya_es_cliente" });
      expect(await contar("trainers")).toBe(1);
    });

    it("cuentas distintas reciben entrenadores distintos", async () => {
      const a = await hacerseEntrenador(database.db, "sub-a");
      const b = await hacerseEntrenador(database.db, "sub-b");

      expect(a).not.toEqual(b);
      expect(await contar("trainers")).toBe(2);
    });

    it("tres peticiones a la vez de la misma cuenta crean un solo entrenador (spec 006, D4)", async () => {
      // Se repite en varias rondas porque sin el lock la carrera no se pierde siempre.
      const rondas = 20;
      for (let ronda = 0; ronda < rondas; ronda++) {
        const sub = `sub-concurrente-${ronda}`;

        const resultados = await Promise.all([
          hacerseEntrenador(database.db, sub),
          hacerseEntrenador(database.db, sub),
          hacerseEntrenador(database.db, sub),
        ]);

        expect(resultados.map((r) => r.resultado).sort()).toEqual([
          "creado",
          "existente",
          "existente",
        ]);
      }
      expect(await contar("trainers")).toBe(rondas);
    });
  });

  describe("crearClienteConInvitacion", () => {
    it("crea el cliente sin cuenta, con sus datos y colgado de su entrenador", async () => {
      const trainerId = await crearEntrenador();

      const { clientId } = await crearClienteConInvitacion(database.db, {
        trainerId,
        name: "Ana Pérez",
        email: "ana@example.com",
        ahora,
      });

      const cliente = await database.db
        .selectFrom("clients")
        .selectAll()
        .where("id", "=", clientId)
        .executeTakeFirstOrThrow();
      expect(cliente.trainer_id).toBe(trainerId);
      expect(cliente.auth_user_id).toBeNull();
      expect(cliente.name).toBe("Ana Pérez");
      expect(cliente.email).toBe("ana@example.com");
    });

    it("el correo es opcional: sin él queda null", async () => {
      const trainerId = await crearEntrenador();

      const { clientId } = await crearClienteConInvitacion(database.db, {
        trainerId,
        name: "Ana",
        ahora,
      });

      const cliente = await database.db
        .selectFrom("clients")
        .select("email")
        .where("id", "=", clientId)
        .executeTakeFirstOrThrow();
      expect(cliente.email).toBeNull();
    });

    it("guarda una invitación sin usar que vence a los 7 días, con el hash y nunca el código", async () => {
      const trainerId = await crearEntrenador();

      const { clientId, code, expiresAt } = await crearClienteConInvitacion(database.db, {
        trainerId,
        name: "Ana",
        ahora,
      });

      const invitaciones = await database.db.selectFrom("invitations").selectAll().execute();
      expect(invitaciones).toHaveLength(1);
      expect(invitaciones[0]?.client_id).toBe(clientId);
      expect(invitaciones[0]?.code_hash).toBe(hashCodigo(code));
      expect(invitaciones[0]?.code_hash).not.toBe(code);
      expect(invitaciones[0]?.used_at).toBeNull();
      expect(invitaciones[0]?.expires_at).toEqual(venceEn);
      expect(expiresAt).toEqual(venceEn);
    });

    it("dos clientes del mismo entrenador reciben códigos distintos", async () => {
      const trainerId = await crearEntrenador();

      const uno = await crearClienteConInvitacion(database.db, { trainerId, name: "Ana", ahora });
      const dos = await crearClienteConInvitacion(database.db, { trainerId, name: "Luis", ahora });

      expect(uno.code).not.toBe(dos.code);
      expect(uno.clientId).not.toBe(dos.clientId);
    });

    it("si falla la invitación no queda el cliente: todo o nada", async () => {
      const trainerId = await crearEntrenador();

      await expect(
        crearClienteConInvitacion(database.db, {
          trainerId,
          name: "Ana",
          ahora,
          generar: () => ({ code: "x", codeHash: "no-es-un-hash" }),
        }),
      ).rejects.toThrow(/invitations_code_hash_format/);

      expect(await contar("clients")).toBe(0);
      expect(await contar("invitations")).toBe(0);
    });

    it("con un entrenador que no existe no se crea nada", async () => {
      await expect(
        crearClienteConInvitacion(database.db, {
          trainerId: randomUUID(),
          name: "Ana",
          ahora,
        }),
      ).rejects.toThrow(/foreign key constraint/);

      expect(await contar("clients")).toBe(0);
    });
  });

  describe("reemitirInvitacion", () => {
    it("el dueño recibe un código nuevo que vence a los 7 días desde ahora", async () => {
      const trainerId = await crearEntrenador();
      const { clientId } = await crearClienteConInvitacion(database.db, {
        trainerId,
        name: "Ana",
        ahora: new Date("2026-12-01T00:00:00.000Z"),
      });

      const resultado = await reemitirInvitacion(database.db, { trainerId, clientId, ahora });

      expect(resultado.resultado).toBe("reemitida");
      if (resultado.resultado !== "reemitida") return;
      expect(resultado.expiresAt).toEqual(venceEn);
      const invitaciones = await database.db.selectFrom("invitations").selectAll().execute();
      expect(invitaciones).toHaveLength(1);
      expect(invitaciones[0]?.code_hash).toBe(hashCodigo(resultado.code));
      expect(invitaciones[0]?.expires_at).toEqual(venceEn);
    });

    it("el código anterior deja de existir: solo queda la invitación nueva", async () => {
      const trainerId = await crearEntrenador();
      const original = await crearClienteConInvitacion(database.db, {
        trainerId,
        name: "Ana",
        ahora,
      });

      await reemitirInvitacion(database.db, { trainerId, clientId: original.clientId, ahora });

      const hashes = (
        await database.db.selectFrom("invitations").select("code_hash").execute()
      ).map((fila) => fila.code_hash);
      expect(hashes).toHaveLength(1);
      expect(hashes).not.toContain(hashCodigo(original.code));
    });

    it("otro entrenador no puede reemitir y la invitación queda intacta", async () => {
      const dueno = await crearEntrenador();
      const intruso = await crearEntrenador();
      const original = await crearClienteConInvitacion(database.db, {
        trainerId: dueno,
        name: "Ana",
        ahora,
      });

      const resultado = await reemitirInvitacion(database.db, {
        trainerId: intruso,
        clientId: original.clientId,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "cliente_no_es_tuyo" });
      const hashes = (
        await database.db.selectFrom("invitations").select("code_hash").execute()
      ).map((fila) => fila.code_hash);
      expect(hashes).toEqual([hashCodigo(original.code)]);
    });

    it("un cliente que no existe se trata igual que uno ajeno", async () => {
      const trainerId = await crearEntrenador();

      const resultado = await reemitirInvitacion(database.db, {
        trainerId,
        clientId: randomUUID(),
        ahora,
      });

      expect(resultado).toEqual({ resultado: "cliente_no_es_tuyo" });
    });

    it("si el cliente ya está vinculado a una cuenta, no se reemite", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId, "sub-del-cliente");

      const resultado = await reemitirInvitacion(database.db, { trainerId, clientId, ahora });

      expect(resultado).toEqual({ resultado: "ya_vinculado" });
      expect(await contar("invitations")).toBe(0);
    });

    it("el cliente ajeno ya vinculado no revela que está vinculado: sigue siendo ajeno", async () => {
      const dueno = await crearEntrenador();
      const intruso = await crearEntrenador();
      const clientId = await crearCliente(dueno, "sub-del-cliente");

      const resultado = await reemitirInvitacion(database.db, {
        trainerId: intruso,
        clientId,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "cliente_no_es_tuyo" });
    });
  });
});
