import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { createLocalJWKSet } from "jose";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { crearVerificador, ProveedorNoDisponible, type VerificadorDeToken } from "../src/auth.js";
import { guardiaDeCliente } from "../src/auth-guard.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

describe.skipIf(!url)("guardia de cliente: autenticación y autorización (spec 005, PR F1)", () => {
  let database: Database;
  let auth: AuthDePrueba;
  let verificador: VerificadorDeToken;
  /** Cuántas veces llegó una petición a una ruta: una petición negada nunca debe llegar. */
  let llegadas = 0;

  beforeAll(async () => {
    database = createDatabase(url, noop);
    expect((await createMigrator(database.db).migrateToLatest()).error).toBeUndefined();
    auth = await crearAuthDePrueba();
    verificador = crearVerificador({ claves: createLocalJWKSet(auth.jwks), issuer: auth.issuer });
  });

  // Destructivo: solo contra una base local o de CI, nunca contra la rama coachlink de Neon.
  beforeEach(async () => {
    await sql`TRUNCATE trainers CASCADE`.execute(database.db);
    llegadas = 0;
  });

  afterAll(async () => {
    await database.close();
  });

  /** Una app mínima con las rutas que protegerá el PR F2, sin ninguna lógica propia. */
  async function crearApp(opciones: { verificador: VerificadorDeToken; db: Database["db"] }) {
    const app = Fastify();
    app.addHook("onRequest", guardiaDeCliente(opciones));
    const responder = async () => {
      llegadas += 1;
      return { ok: true };
    };
    app.post("/clients/:clientId/logs", responder);
    app.get("/clients/:clientId/changes", responder);
    app.delete("/clients/:clientId/logs", responder);
    await app.ready();
    return app;
  }

  let app: FastifyInstance;
  beforeEach(async () => {
    app = await crearApp({ verificador, db: database.db });
    return async () => {
      await app.close();
    };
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

  async function conToken(sub: string) {
    return { authorization: `Bearer ${await auth.firmar({ sub })}` };
  }

  function registrar(clientId: string, headers: Record<string, string> = {}) {
    return app.inject({ method: "POST", url: `/clients/${clientId}/logs`, headers, payload: {} });
  }

  function leer(clientId: string, headers: Record<string, string> = {}) {
    return app.inject({ method: "GET", url: `/clients/${clientId}/changes`, headers });
  }

  /** Una base de datos a la que no se puede conectar: nadie escucha en ese puerto. */
  function baseInalcanzable(): Database {
    return createDatabase("postgres://postgres:dev@127.0.0.1:1/postgres", noop);
  }

  describe("autenticación: 401", () => {
    const sinCredenciales: Record<string, () => Promise<Record<string, string>>> = {
      "sin cabecera Authorization": async () => ({}),
      "con otro esquema (Basic)": async () => ({ authorization: "Basic dXNlcjpwYXNz" }),
      "con Bearer pero sin token": async () => ({ authorization: "Bearer " }),
      "con el esquema pegado a otro texto": async () => ({
        authorization: `xBearer ${await auth.firmar({ sub: "sub-cliente" })}`,
      }),
      "con un token mal formado": async () => ({ authorization: "Bearer esto-no-es-un-jwt" }),
      "con un token caducado": async () => ({
        authorization: `Bearer ${await auth.firmar({ expiraEnSegundos: -3600 })}`,
      }),
      "con un token de otro emisor": async () => ({
        authorization: `Bearer ${await auth.firmar({ issuer: "https://otro.example.test" })}`,
      }),
    };

    for (const [caso, fabricar] of Object.entries(sinCredenciales)) {
      it(`${caso} responde 401 sin llegar a la ruta`, async () => {
        const trainerId = await crearEntrenador();
        const clientId = await crearCliente(trainerId);

        const respuesta = await registrar(clientId, await fabricar());

        expect(respuesta.statusCode).toBe(401);
        expect(respuesta.json()).toEqual({ error: "unauthorized" });
        expect(respuesta.headers["www-authenticate"]).toBe("Bearer");
        expect(llegadas).toBe(0);
      });
    }

    it("comprueba el token antes de tocar la base de datos", async () => {
      const inalcanzable = baseInalcanzable();
      const appConBaseCaida = await crearApp({ verificador, db: inalcanzable.db });

      const respuesta = await appConBaseCaida.inject({
        method: "GET",
        url: `/clients/${randomUUID()}/changes`,
      });
      await appConBaseCaida.close();
      await inalcanzable.close();

      expect(respuesta.statusCode).toBe(401);
    });
  });

  describe("proveedor de autenticación caído: 503", () => {
    it("responde 503 auth_unavailable, sin WWW-Authenticate y sin llegar a la ruta", async () => {
      const caido: VerificadorDeToken = {
        verificar: async () => {
          throw new ProveedorNoDisponible();
        },
      };
      const appConProveedorCaido = await crearApp({ verificador: caido, db: database.db });

      const respuesta = await appConProveedorCaido.inject({
        method: "GET",
        url: `/clients/${randomUUID()}/changes`,
        headers: { authorization: "Bearer cualquiera" },
      });
      await appConProveedorCaido.close();

      expect(respuesta.statusCode).toBe(503);
      expect(respuesta.json()).toEqual({ error: "auth_unavailable" });
      expect(respuesta.headers["www-authenticate"]).toBeUndefined();
      expect(llegadas).toBe(0);
    });

    it("un error inesperado del verificador falla cerrado: 500, nunca pasa", async () => {
      const roto: VerificadorDeToken = {
        verificar: async () => {
          throw new Error("algo que no esperábamos");
        },
      };
      const appRota = await crearApp({ verificador: roto, db: database.db });

      const respuesta = await appRota.inject({
        method: "GET",
        url: `/clients/${randomUUID()}/changes`,
        headers: { authorization: "Bearer cualquiera" },
      });
      await appRota.close();

      expect(respuesta.statusCode).toBe(500);
      expect(llegadas).toBe(0);
    });
  });

  describe("autorización: 403", () => {
    it("un cliente registra y lee en lo suyo", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId, "sub-cliente");
      const headers = await conToken("sub-cliente");

      expect((await registrar(clientId, headers)).statusCode).toBe(200);
      expect((await leer(clientId, headers)).statusCode).toBe(200);
      expect(llegadas).toBe(2);
    });

    it("el esquema Bearer no distingue mayúsculas", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId, "sub-cliente");
      const token = await auth.firmar({ sub: "sub-cliente" });

      const respuesta = await leer(clientId, { authorization: `bearer ${token}` });

      expect(respuesta.statusCode).toBe(200);
    });

    it("un cliente no registra ni lee en el cliente de otro", async () => {
      const trainerId = await crearEntrenador();
      await crearCliente(trainerId, "sub-cliente");
      const ajeno = await crearCliente(trainerId, "sub-ajeno");
      const headers = await conToken("sub-cliente");

      for (const respuesta of [await registrar(ajeno, headers), await leer(ajeno, headers)]) {
        expect(respuesta.statusCode).toBe(403);
        expect(respuesta.json()).toEqual({ error: "forbidden" });
      }
      expect(llegadas).toBe(0);
    });

    it("un entrenador lee los registros de su cliente, pero no registra", async () => {
      const trainerId = await crearEntrenador("sub-entrenador");
      const clientId = await crearCliente(trainerId);
      const headers = await conToken("sub-entrenador");

      expect((await leer(clientId, headers)).statusCode).toBe(200);
      expect((await registrar(clientId, headers)).statusCode).toBe(403);
      expect(llegadas).toBe(1);
    });

    it("un entrenador no lee los registros del cliente de otro entrenador", async () => {
      await crearEntrenador("sub-entrenador");
      const otro = await crearEntrenador();
      const clienteDeOtro = await crearCliente(otro);

      const respuesta = await leer(clienteDeOtro, await conToken("sub-entrenador"));

      expect(respuesta.statusCode).toBe(403);
      expect(llegadas).toBe(0);
    });

    it("un cliente que no existe da el mismo 403 que uno ajeno", async () => {
      await crearEntrenador("sub-entrenador");

      const respuesta = await leer(randomUUID(), await conToken("sub-entrenador"));

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
    });

    it("quien se registró en el proveedor pero no está en nuestras tablas no puede nada", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId);
      const headers = await conToken("alguien-que-se-registro-solo");

      expect((await registrar(clientId, headers)).statusCode).toBe(403);
      expect((await leer(clientId, headers)).statusCode).toBe(403);
      expect(llegadas).toBe(0);
    });

    it("una identidad que es entrenador y cliente a la vez no puede nada", async () => {
      const trainerId = await crearEntrenador("sub-doble");
      const clientId = await crearCliente(trainerId, "sub-doble");
      const headers = await conToken("sub-doble");

      expect((await registrar(clientId, headers)).statusCode).toBe(403);
      expect((await leer(clientId, headers)).statusCode).toBe(403);
      expect(llegadas).toBe(0);
    });

    it("un clientId que no es un uuid se niega con 403, no con un error de la base", async () => {
      await crearEntrenador("sub-entrenador");

      const respuesta = await leer("no-es-un-uuid", await conToken("sub-entrenador"));

      expect(respuesta.statusCode).toBe(403);
      expect(llegadas).toBe(0);
    });

    it("un método que no tiene acción asignada se niega, incluso al dueño", async () => {
      const trainerId = await crearEntrenador();
      const clientId = await crearCliente(trainerId, "sub-cliente");

      const respuesta = await app.inject({
        method: "DELETE",
        url: `/clients/${clientId}/logs`,
        headers: await conToken("sub-cliente"),
      });

      expect(respuesta.statusCode).toBe(403);
      expect(llegadas).toBe(0);
    });

    it("si la base de datos falla al autorizar, falla cerrado: 500 y no llega a la ruta", async () => {
      const inalcanzable = baseInalcanzable();
      const appConBaseCaida = await crearApp({ verificador, db: inalcanzable.db });

      const respuesta = await appConBaseCaida.inject({
        method: "GET",
        url: `/clients/${randomUUID()}/changes`,
        headers: await conToken("sub-cualquiera"),
      });
      await appConBaseCaida.close();
      await inalcanzable.close();

      expect(respuesta.statusCode).toBe(500);
      expect(llegadas).toBe(0);
    });
  });
});
