import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { createLocalJWKSet } from "jose";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { crearVerificador, ProveedorNoDisponible, type VerificadorDeToken } from "../src/auth.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

const op = {
  deviceOpId: "22222222-2222-4222-8222-222222222222",
  exercise: "press banca",
  reps: 8,
  weightKg: 62.5,
  performedAt: "2026-12-04T10:00:00-05:00",
};

describe.skipIf(!url)("rutas de sincronización detrás de la guardia (spec 005, PR F2)", () => {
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
    await sql`TRUNCATE trainers, workout_logs CASCADE`.execute(database.db);
    app = buildApp({ logLevel: "silent", version: "abc1234", database, verificador });
  });

  afterEach(() => app.close());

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

  async function crearCliente(trainerId: string, authUserId: string = randomUUID()) {
    const id = randomUUID();
    await sql`INSERT INTO clients (id, trainer_id, auth_user_id)
      VALUES (${id}, ${trainerId}, ${authUserId})`.execute(database.db);
    return id;
  }

  async function conToken(sub: string) {
    return { authorization: `Bearer ${await auth.firmar({ sub })}` };
  }

  function registrar(clientId: string, headers: Record<string, string> = {}) {
    return app.inject({
      method: "POST",
      url: `/clients/${clientId}/logs`,
      headers,
      payload: { ops: [op] },
    });
  }

  function leer(clientId: string, headers: Record<string, string> = {}) {
    return app.inject({ method: "GET", url: `/clients/${clientId}/changes`, headers });
  }

  async function contarRegistros(): Promise<number> {
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM workout_logs`.execute(database.db);
    return rows[0]?.n ?? 0;
  }

  it("sin token, registrar y leer responden 401 y no se escribe nada", async () => {
    const trainerId = await crearEntrenador();
    const clientId = await crearCliente(trainerId);

    const registro = await registrar(clientId);
    const lectura = await leer(clientId);

    expect(registro.statusCode).toBe(401);
    expect(lectura.statusCode).toBe(401);
    expect(await contarRegistros()).toBe(0);
  });

  it("un cliente registra en lo suyo y lo lee de vuelta", async () => {
    const trainerId = await crearEntrenador();
    const clientId = await crearCliente(trainerId, "sub-cliente");
    const headers = await conToken("sub-cliente");

    const registro = await registrar(clientId, headers);
    const lectura = await leer(clientId, headers);

    expect(registro.statusCode).toBe(200);
    expect(lectura.statusCode).toBe(200);
    expect(lectura.json().changes).toHaveLength(1);
  });

  it("un cliente no registra ni lee en el cliente de otro, y no se escribe nada", async () => {
    const trainerId = await crearEntrenador();
    await crearCliente(trainerId, "sub-cliente");
    const ajeno = await crearCliente(trainerId, "sub-ajeno");
    const headers = await conToken("sub-cliente");

    expect((await registrar(ajeno, headers)).statusCode).toBe(403);
    expect((await leer(ajeno, headers)).statusCode).toBe(403);
    expect(await contarRegistros()).toBe(0);
  });

  it("un entrenador lee los registros de su cliente, pero no registra", async () => {
    const trainerId = await crearEntrenador("sub-entrenador");
    const clientId = await crearCliente(trainerId, "sub-cliente");
    await registrar(clientId, await conToken("sub-cliente"));
    const headers = await conToken("sub-entrenador");

    const lectura = await leer(clientId, headers);
    const registro = await registrar(clientId, headers);

    expect(lectura.statusCode).toBe(200);
    expect(lectura.json().changes).toHaveLength(1);
    expect(registro.statusCode).toBe(403);
    expect(await contarRegistros()).toBe(1);
  });

  it("quien se registró en el proveedor sin estar en nuestras tablas no puede nada", async () => {
    const trainerId = await crearEntrenador();
    const clientId = await crearCliente(trainerId);
    const headers = await conToken("alguien-que-se-registro-solo");

    expect((await registrar(clientId, headers)).statusCode).toBe(403);
    expect((await leer(clientId, headers)).statusCode).toBe(403);
    expect(await contarRegistros()).toBe(0);
  });

  it("un clientId que no es un uuid responde 403, ya no 400", async () => {
    const headers = await conToken("sub-cualquiera");

    const respuesta = await registrar("abc", headers);

    expect(respuesta.statusCode).toBe(403);
    expect(respuesta.json()).toEqual({ error: "forbidden" });
  });

  it("con el proveedor caído responde 503 y no se escribe nada", async () => {
    const trainerId = await crearEntrenador();
    const clientId = await crearCliente(trainerId, "sub-cliente");
    const caido: VerificadorDeToken = {
      verificar: async () => {
        throw new ProveedorNoDisponible();
      },
    };
    const appConProveedorCaido = buildApp({
      logLevel: "silent",
      version: "abc1234",
      database,
      verificador: caido,
    });

    const respuesta = await appConProveedorCaido.inject({
      method: "POST",
      url: `/clients/${clientId}/logs`,
      headers: { authorization: "Bearer cualquiera" },
      payload: { ops: [op] },
    });
    await appConProveedorCaido.close();

    expect(respuesta.statusCode).toBe(503);
    expect(respuesta.json()).toEqual({ error: "auth_unavailable" });
    expect(await contarRegistros()).toBe(0);
  });

  it("si la base de datos no responde, el cliente solo ve un 500 genérico", async () => {
    const inalcanzable = createDatabase("postgres://postgres:dev@127.0.0.1:1/postgres", noop);
    const appSinBase = buildApp({
      logLevel: "silent",
      version: "abc1234",
      database: { ping: () => Promise.resolve(), db: inalcanzable.db },
      verificador,
    });

    const respuesta = await appSinBase.inject({
      method: "GET",
      url: `/clients/${randomUUID()}/changes`,
      headers: await conToken("sub-cualquiera"),
    });
    await appSinBase.close();
    await inalcanzable.close();

    expect(respuesta.statusCode).toBe(500);
    expect(respuesta.json()).toEqual({ error: "internal_error" });
    expect(respuesta.body).not.toContain("127.0.0.1");
  });

  it("/health y /ready siguen siendo públicas: responden sin token", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    const ready = await app.inject({ method: "GET", url: "/ready" });

    expect(health.statusCode).toBe(200);
    expect(ready.statusCode).toBe(200);
  });
});
