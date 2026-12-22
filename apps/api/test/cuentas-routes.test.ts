import { randomUUID } from "node:crypto";
import { AccountErrorResponse, TrainerResponse } from "@coachlink/contracts";
import type { FastifyInstance } from "fastify";
import { createLocalJWKSet } from "jose";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { crearVerificador, type VerificadorDeToken } from "../src/auth.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

describe.skipIf(!url)("rutas de cuentas (spec 006, PR D)", () => {
  let database: Database;
  let auth: AuthDePrueba;
  let verificador: VerificadorDeToken;
  let app: FastifyInstance;

  beforeAll(async () => {
    database = createDatabase(url, noop);
    expect((await createMigrator(database.db).migrateToLatest()).error).toBeUndefined();
    auth = await crearAuthDePrueba();
    verificador = crearVerificador({ claves: createLocalJWKSet(auth.jwks), issuer: auth.issuer });
  });

  // Destructivo: solo contra una base local o de CI, nunca contra la rama coachlink de Neon.
  beforeEach(async () => {
    await sql`TRUNCATE trainers CASCADE`.execute(database.db);
    app = buildApp({ logLevel: "silent", version: "abc1234", database, verificador });
  });

  afterEach(() => app.close());

  afterAll(async () => {
    await database.close();
  });

  async function conToken(sub: string) {
    return { authorization: `Bearer ${await auth.firmar({ sub })}` };
  }

  async function contar(tabla: "trainers" | "clients" | "invitations"): Promise<number> {
    const { rows } = await sql<{
      n: string;
    }>`SELECT count(*)::text AS n FROM ${sql.table(tabla)}`.execute(database.db);
    return Number(rows[0]?.n);
  }

  async function sembrarEntrenador(authUserId: string): Promise<string> {
    const id = randomUUID();
    await sql`INSERT INTO trainers (id, auth_user_id) VALUES (${id}, ${authUserId})`.execute(
      database.db,
    );
    return id;
  }

  async function sembrarCliente(trainerId: string, authUserId: string | null): Promise<string> {
    const id = randomUUID();
    await sql`INSERT INTO clients (id, trainer_id, auth_user_id)
      VALUES (${id}, ${trainerId}, ${authUserId})`.execute(database.db);
    return id;
  }

  describe("POST /trainers", () => {
    it("una cuenta sin perfil se hace entrenador: 201 con su trainerId y la fila (C1)", async () => {
      const respuesta = await app.inject({
        method: "POST",
        url: "/trainers",
        headers: await conToken("sub-ana"),
      });

      expect(respuesta.statusCode).toBe(201);
      const { trainerId } = TrainerResponse.parse(respuesta.json());
      const filas = await database.db.selectFrom("trainers").selectAll().execute();
      expect(filas).toHaveLength(1);
      expect(filas[0]).toMatchObject({ id: trainerId, auth_user_id: "sub-ana" });
    });

    it("repetirlo es idempotente: 200 con el mismo trainerId y sin otra fila (C2)", async () => {
      const headers = await conToken("sub-ana");
      const primera = await app.inject({ method: "POST", url: "/trainers", headers });
      const segunda = await app.inject({ method: "POST", url: "/trainers", headers });

      expect(primera.statusCode).toBe(201);
      expect(segunda.statusCode).toBe(200);
      expect(TrainerResponse.parse(segunda.json())).toEqual(TrainerResponse.parse(primera.json()));
      expect(await contar("trainers")).toBe(1);
    });

    it("un cliente no puede hacerse entrenador: 409 already_has_profile y no se escribe nada (C3)", async () => {
      const entrenadorDelCliente = await sembrarEntrenador("sub-otro-entrenador");
      const clientId = await sembrarCliente(entrenadorDelCliente, "sub-cliente");

      const respuesta = await app.inject({
        method: "POST",
        url: "/trainers",
        headers: await conToken("sub-cliente"),
      });

      expect(respuesta.statusCode).toBe(409);
      expect(AccountErrorResponse.parse(respuesta.json())).toEqual({
        error: "already_has_profile",
      });
      expect(await contar("trainers")).toBe(1);
      const cliente = await database.db
        .selectFrom("clients")
        .select(["id", "auth_user_id"])
        .execute();
      expect(cliente).toEqual([{ id: clientId, auth_user_id: "sub-cliente" }]);
    });

    it("sin token responde 401 y no se escribe nada", async () => {
      const respuesta = await app.inject({ method: "POST", url: "/trainers" });

      expect(respuesta.statusCode).toBe(401);
      expect(await contar("trainers")).toBe(0);
    });

    it("ignora el cuerpo: la identidad sale del token, no de lo que envíe quien llama", async () => {
      const idImpuesto = randomUUID();

      const respuesta = await app.inject({
        method: "POST",
        url: "/trainers",
        headers: await conToken("sub-ana"),
        payload: { trainerId: idImpuesto, auth_user_id: "sub-otra-cuenta" },
      });

      expect(respuesta.statusCode).toBe(201);
      const { trainerId } = TrainerResponse.parse(respuesta.json());
      expect(trainerId).not.toBe(idImpuesto);
      const filas = await database.db
        .selectFrom("trainers")
        .select(["id", "auth_user_id"])
        .execute();
      expect(filas).toEqual([{ id: trainerId, auth_user_id: "sub-ana" }]);
    });
  });
});
