import { createHash, randomUUID } from "node:crypto";
import {
  AccountErrorResponse,
  CreateClientResponse,
  InvalidRequestResponse,
  MeResponse,
  RedeemResponse,
  ReissueInvitationResponse,
  TrainerResponse,
} from "@coachlink/contracts";
import type { FastifyInstance } from "fastify";
import { createLocalJWKSet } from "jose";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { crearVerificador, type VerificadorDeToken } from "../src/auth.js";
import { crearClienteConInvitacion } from "../src/cuentas-db.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

describe.skipIf(!url)("rutas de cuentas (spec 006)", () => {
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

  describe("POST /clients", () => {
    // Siete días en milisegundos, escrito a mano: si se importara la constante del código, el test
    // daría por bueno cualquier valor que ella tuviera.
    const SIETE_DIAS_MS = 7 * 24 * 60 * 60 * 1000;

    async function altaDeCliente(sub: string, payload?: unknown) {
      return app.inject({
        method: "POST",
        url: "/clients",
        headers: await conToken(sub),
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
    }

    it("el entrenador da de alta a un cliente: 201 con clientId y code, y las filas (C4)", async () => {
      await sembrarEntrenador("sub-otro-entrenador");
      const entrenador = await sembrarEntrenador("sub-entrenador");

      const antes = Date.now();
      const respuesta = await altaDeCliente("sub-entrenador", {
        name: "Ana Pérez",
        email: "ana@example.com",
      });
      const despues = Date.now();

      expect(respuesta.statusCode).toBe(201);
      const { clientId } = CreateClientResponse.parse(respuesta.json());
      const clientes = await database.db
        .selectFrom("clients")
        .select(["id", "trainer_id", "auth_user_id", "name", "email"])
        .execute();
      expect(clientes).toEqual([
        {
          id: clientId,
          trainer_id: entrenador,
          auth_user_id: null,
          name: "Ana Pérez",
          email: "ana@example.com",
        },
      ]);
      const invitaciones = await database.db
        .selectFrom("invitations")
        .select(["client_id", "used_at", "expires_at"])
        .execute();
      expect(invitaciones).toHaveLength(1);
      expect(invitaciones[0]).toMatchObject({ client_id: clientId, used_at: null });
      const vence = invitaciones[0]?.expires_at.getTime() ?? 0;
      expect(vence).toBeGreaterThanOrEqual(antes + SIETE_DIAS_MS);
      expect(vence).toBeLessThanOrEqual(despues + SIETE_DIAS_MS);
    });

    it("el código no se guarda en claro: solo su hash SHA-256 (C6)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await altaDeCliente("sub-entrenador", { name: "Ana" });

      const { code } = CreateClientResponse.parse(respuesta.json());
      // 43 caracteres base64url son 32 bytes: 256 bits de entropía, el doble del mínimo de la spec.
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const { rows } = await sql<{ fila: string }>`
        SELECT row_to_json(i)::text AS fila FROM invitations i
        UNION ALL SELECT row_to_json(c)::text FROM clients c
        UNION ALL SELECT row_to_json(t)::text FROM trainers t`.execute(database.db);
      expect(rows.length).toBeGreaterThan(0);
      for (const { fila } of rows) {
        expect(fila).not.toContain(code);
      }
      const invitaciones = await database.db
        .selectFrom("invitations")
        .select("code_hash")
        .execute();
      expect(invitaciones).toEqual([
        { code_hash: createHash("sha256").update(code).digest("hex") },
      ]);
    });

    it("recorta el nombre y el correo y guarda el correo en minúsculas (C4)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await altaDeCliente("sub-entrenador", {
        name: "  Ana Pérez  ",
        email: "  ANA@Example.COM ",
      });

      expect(respuesta.statusCode).toBe(201);
      const clientes = await database.db.selectFrom("clients").select(["name", "email"]).execute();
      expect(clientes).toEqual([{ name: "Ana Pérez", email: "ana@example.com" }]);
    });

    it("el correo es opcional: sin él se guarda null (C4)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await altaDeCliente("sub-entrenador", { name: "Ana" });

      expect(respuesta.statusCode).toBe(201);
      const clientes = await database.db.selectFrom("clients").select(["name", "email"]).execute();
      expect(clientes).toEqual([{ name: "Ana", email: null }]);
    });

    it("acepta un nombre de exactamente 80 caracteres (C4)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await altaDeCliente("sub-entrenador", { name: "a".repeat(80) });

      expect(respuesta.statusCode).toBe(201);
    });

    it.each([
      ["un nombre vacío", { name: "" }, "name"],
      ["un nombre de solo espacios", { name: "   " }, "name"],
      ["un nombre de 81 caracteres", { name: "a".repeat(81) }, "name"],
      ["un cuerpo sin nombre", { email: "ana@example.com" }, "name"],
      ["un correo sin formato válido", { name: "Ana", email: "esto-no-es-un-correo" }, "email"],
      ["un correo vacío", { name: "Ana", email: "" }, "email"],
    ])(
      "con %s responde 400 invalid_request y no se escribe nada (C4)",
      async (_caso, payload, campo) => {
        await sembrarEntrenador("sub-entrenador");

        const respuesta = await altaDeCliente("sub-entrenador", payload);

        expect(respuesta.statusCode).toBe(400);
        const { issues } = InvalidRequestResponse.parse(respuesta.json());
        expect(issues.map((issue) => issue.path)).toContain(campo);
        expect(await contar("clients")).toBe(0);
        expect(await contar("invitations")).toBe(0);
      },
    );

    it("sin cuerpo responde 400 invalid_request y no se escribe nada (C4)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await altaDeCliente("sub-entrenador");

      expect(respuesta.statusCode).toBe(400);
      expect(InvalidRequestResponse.parse(respuesta.json()).error).toBe("invalid_request");
      expect(await contar("clients")).toBe(0);
    });

    it("ignora los campos que no son del cliente: el entrenador sale del token (C4)", async () => {
      const entrenador = await sembrarEntrenador("sub-entrenador");
      const ajeno = await sembrarEntrenador("sub-otro-entrenador");

      const respuesta = await altaDeCliente("sub-entrenador", {
        name: "Ana",
        trainer_id: ajeno,
        auth_user_id: "sub-intruso",
      });

      expect(respuesta.statusCode).toBe(201);
      const clientes = await database.db
        .selectFrom("clients")
        .select(["trainer_id", "auth_user_id"])
        .execute();
      expect(clientes).toEqual([{ trainer_id: entrenador, auth_user_id: null }]);
    });

    it("un cliente no da de alta a nadie: 403 forbidden y no se escribe nada (C5)", async () => {
      const entrenador = await sembrarEntrenador("sub-entrenador");
      await sembrarCliente(entrenador, "sub-cliente");

      const respuesta = await altaDeCliente("sub-cliente", { name: "Otro" });

      expect(respuesta.statusCode).toBe(403);
      expect(AccountErrorResponse.parse(respuesta.json())).toEqual({ error: "forbidden" });
      expect(await contar("clients")).toBe(1);
      expect(await contar("invitations")).toBe(0);
    });

    it("una cuenta sin perfil no da de alta a nadie: 403 forbidden y no se escribe nada (C5)", async () => {
      const respuesta = await altaDeCliente("sub-sin-perfil", { name: "Otro" });

      expect(respuesta.statusCode).toBe(403);
      expect(AccountErrorResponse.parse(respuesta.json())).toEqual({ error: "forbidden" });
      expect(await contar("trainers")).toBe(0);
      expect(await contar("clients")).toBe(0);
      expect(await contar("invitations")).toBe(0);
    });

    it("la autorización va antes que la validación: quien no puede recibe 403 aunque el cuerpo sea inválido", async () => {
      const respuesta = await altaDeCliente("sub-sin-perfil", { name: "" });

      expect(respuesta.statusCode).toBe(403);
    });

    it("sin token responde 401 y no se escribe nada", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await app.inject({
        method: "POST",
        url: "/clients",
        payload: { name: "Ana" },
      });

      expect(respuesta.statusCode).toBe(401);
      expect(await contar("clients")).toBe(0);
    });
  });

  describe("POST /invitations/redeem", () => {
    // Fecha literal: una invitación creada el 1 de enero vence el 8, mucho antes de hoy.
    const creadaHaceMucho = new Date("2026-01-01T00:00:00.000Z");
    const inexistente = "A".repeat(43);

    /** Un cliente nuevo de un entrenador nuevo, con su invitación vigente (o creada en `ahora`). */
    async function invitar(ahora?: Date) {
      const trainerId = await sembrarEntrenador(`sub-entrenador-${randomUUID()}`);
      return crearClienteConInvitacion(database.db, {
        trainerId,
        name: "Ana",
        ...(ahora === undefined ? {} : { ahora }),
      });
    }

    async function canjear(sub: string, payload?: unknown) {
      return app.inject({
        method: "POST",
        url: "/invitations/redeem",
        headers: await conToken(sub),
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
    }

    async function cuentasDeLosClientes() {
      return database.db.selectFrom("clients").select(["id", "auth_user_id"]).execute();
    }

    async function usosDeLasInvitaciones() {
      const filas = await database.db.selectFrom("invitations").select("used_at").execute();
      return filas.map((fila) => fila.used_at);
    }

    it("una cuenta sin perfil canjea un código válido y queda como ese cliente (C7)", async () => {
      const { clientId, code } = await invitar();

      const respuesta = await canjear("sub-ana", { code });

      expect(respuesta.statusCode).toBe(200);
      expect(RedeemResponse.parse(respuesta.json())).toEqual({ clientId });
      expect(await cuentasDeLosClientes()).toEqual([{ id: clientId, auth_user_id: "sub-ana" }]);
      const usos = await usosDeLasInvitaciones();
      expect(usos).toHaveLength(1);
      expect(usos[0]).toBeInstanceOf(Date);
    });

    it("tras el canje la cuenta lee los cambios de su cliente y sigue sin poder leer los de otro (C7)", async () => {
      const { clientId, code } = await invitar();
      const ajeno = await invitar();
      async function leerCambios(id: string) {
        const respuesta = await app.inject({
          method: "GET",
          url: `/clients/${id}/changes`,
          headers: await conToken("sub-ana"),
        });
        return respuesta.statusCode;
      }

      expect(await leerCambios(clientId)).toBe(403);
      await canjear("sub-ana", { code });

      // Que la guardia la deje pasar es lo que importa aquí: qué devuelva la ruta es de otra spec.
      expect([401, 403]).not.toContain(await leerCambios(clientId));
      expect(await leerCambios(ajeno.clientId)).toBe(403);
    });

    it("repetir el canje con la misma cuenta y el mismo código es idempotente (C8)", async () => {
      const { clientId, code } = await invitar();

      const primera = await canjear("sub-ana", { code });
      const usoTrasLaPrimera = await usosDeLasInvitaciones();
      const segunda = await canjear("sub-ana", { code });

      expect(primera.statusCode).toBe(200);
      expect(segunda.statusCode).toBe(200);
      expect(segunda.json()).toEqual({ clientId });
      expect(await usosDeLasInvitaciones()).toEqual(usoTrasLaPrimera);
      expect(await cuentasDeLosClientes()).toEqual([{ id: clientId, auth_user_id: "sub-ana" }]);
    });

    it("un código mal formado responde 400 invalid_code (C9)", async () => {
      await invitar();

      const respuesta = await canjear("sub-ana", { code: "esto-no-es-un-codigo" });

      expect(respuesta.statusCode).toBe(400);
      expect(respuesta.json()).toEqual({ error: "invalid_code" });
    });

    it("un código bien formado que no existe responde 404 invitation_not_found (C9)", async () => {
      await invitar();

      const respuesta = await canjear("sub-ana", { code: inexistente });

      expect(respuesta.statusCode).toBe(404);
      expect(respuesta.json()).toEqual({ error: "invitation_not_found" });
    });

    it("un código vencido responde 410 invitation_expired y no vincula a nadie (C9)", async () => {
      const { code } = await invitar(creadaHaceMucho);

      const respuesta = await canjear("sub-ana", { code });

      expect(respuesta.statusCode).toBe(410);
      expect(respuesta.json()).toEqual({ error: "invitation_expired" });
      expect((await cuentasDeLosClientes()).map((c) => c.auth_user_id)).toEqual([null]);
    });

    it("un código ya usado por otra cuenta responde 409 invitation_already_used (C9)", async () => {
      const { clientId, code } = await invitar();
      await canjear("sub-ana", { code });

      const respuesta = await canjear("sub-beto", { code });

      expect(respuesta.statusCode).toBe(409);
      expect(respuesta.json()).toEqual({ error: "invitation_already_used" });
      expect(await cuentasDeLosClientes()).toEqual([{ id: clientId, auth_user_id: "sub-ana" }]);
    });

    it("un entrenador no puede canjear: 409 already_has_profile y la invitación queda sin usar (C10)", async () => {
      const { code } = await invitar();
      await sembrarEntrenador("sub-entrenador-que-canjea");

      const respuesta = await canjear("sub-entrenador-que-canjea", { code });

      expect(respuesta.statusCode).toBe(409);
      expect(respuesta.json()).toEqual({ error: "already_has_profile" });
      expect(await usosDeLasInvitaciones()).toEqual([null]);
      expect((await cuentasDeLosClientes()).map((c) => c.auth_user_id)).toEqual([null]);
    });

    it("quien ya es otro cliente no puede canjear una segunda invitación (C10)", async () => {
      const entrenador = await sembrarEntrenador("sub-entrenador");
      const propio = await sembrarCliente(entrenador, "sub-ana");
      const { clientId, code } = await invitar();

      const respuesta = await canjear("sub-ana", { code });

      expect(respuesta.statusCode).toBe(409);
      expect(respuesta.json()).toEqual({ error: "already_has_profile" });
      const clientes = await cuentasDeLosClientes();
      expect(clientes).toHaveLength(2);
      expect(clientes).toContainEqual({ id: propio, auth_user_id: "sub-ana" });
      expect(clientes).toContainEqual({ id: clientId, auth_user_id: null });
    });

    it("el formato va antes que el perfil: un entrenador con un código roto recibe 400 invalid_code (D6)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await canjear("sub-entrenador", { code: "roto" });

      expect(respuesta.statusCode).toBe(400);
      expect(respuesta.json()).toEqual({ error: "invalid_code" });
    });

    it("el perfil va antes que la existencia: un entrenador con un código inexistente recibe 409 already_has_profile (D6)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await canjear("sub-entrenador", { code: inexistente });

      expect(respuesta.statusCode).toBe(409);
      expect(respuesta.json()).toEqual({ error: "already_has_profile" });
    });

    it.each([
      ["una petición sin cuerpo", undefined],
      ["un cuerpo sin code", {}],
      ["un code que no es texto", { code: 123 }],
    ])("con %s responde 400 invalid_request y no se escribe nada", async (_caso, payload) => {
      await invitar();

      const respuesta = await canjear("sub-ana", payload);

      expect(respuesta.statusCode).toBe(400);
      expect(InvalidRequestResponse.parse(respuesta.json()).error).toBe("invalid_request");
      expect(await usosDeLasInvitaciones()).toEqual([null]);
      expect((await cuentasDeLosClientes()).map((c) => c.auth_user_id)).toEqual([null]);
    });

    it("ignora los campos que no son el código: la cuenta sale del token", async () => {
      const { clientId, code } = await invitar();

      const respuesta = await canjear("sub-ana", {
        code,
        auth_user_id: "sub-intruso",
        clientId: randomUUID(),
      });

      expect(respuesta.statusCode).toBe(200);
      expect(await cuentasDeLosClientes()).toEqual([{ id: clientId, auth_user_id: "sub-ana" }]);
    });

    it("sin token responde 401 y la invitación queda sin usar", async () => {
      const { code } = await invitar();

      const respuesta = await app.inject({
        method: "POST",
        url: "/invitations/redeem",
        payload: { code },
      });

      expect(respuesta.statusCode).toBe(401);
      expect(await usosDeLasInvitaciones()).toEqual([null]);
    });
  });

  describe("GET /me", () => {
    async function pedirMe(sub: string, url = "/me") {
      return app.inject({ method: "GET", url, headers: await conToken(sub) });
    }

    it("un entrenador recibe su rol y su trainerId (C15)", async () => {
      const trainerId = await sembrarEntrenador("sub-entrenador");

      const respuesta = await pedirMe("sub-entrenador");

      expect(respuesta.statusCode).toBe(200);
      expect(MeResponse.parse(respuesta.json())).toEqual({ role: "trainer", trainerId });
      expect(respuesta.json()).toEqual({ role: "trainer", trainerId });
    });

    it("un cliente recibe su rol y su clientId (C15)", async () => {
      const entrenador = await sembrarEntrenador("sub-entrenador");
      const clientId = await sembrarCliente(entrenador, "sub-ana");

      const respuesta = await pedirMe("sub-ana");

      expect(respuesta.statusCode).toBe(200);
      expect(MeResponse.parse(respuesta.json())).toEqual({ role: "client", clientId });
      expect(respuesta.json()).toEqual({ role: "client", clientId });
    });

    it("una cuenta sin perfil recibe 404 no_profile y no se crea nada (C15)", async () => {
      const respuesta = await pedirMe("sub-sin-perfil");

      expect(respuesta.statusCode).toBe(404);
      expect(respuesta.json()).toEqual({ error: "no_profile" });
      expect(await contar("trainers")).toBe(0);
      expect(await contar("clients")).toBe(0);
    });

    it("un cliente sin vincular no es de nadie: su cuenta sigue sin perfil (C15)", async () => {
      const entrenador = await sembrarEntrenador("sub-entrenador");
      await sembrarCliente(entrenador, null);

      const respuesta = await pedirMe("sub-ana");

      expect(respuesta.statusCode).toBe(404);
      expect(respuesta.json()).toEqual({ error: "no_profile" });
    });

    it("devuelve el perfil de la cuenta del token, no el de otra", async () => {
      await sembrarEntrenador("sub-primero");
      const segundo = await sembrarEntrenador("sub-segundo");

      const respuesta = await pedirMe("sub-segundo");

      expect(respuesta.json()).toEqual({ role: "trainer", trainerId: segundo });
    });

    it("ignora lo que venga en la URL: la cuenta sale del token", async () => {
      await sembrarEntrenador("sub-otro");

      const respuesta = await pedirMe("sub-sin-perfil", "/me?sub=sub-otro");

      expect(respuesta.statusCode).toBe(404);
      expect(respuesta.json()).toEqual({ error: "no_profile" });
    });

    it("una cuenta que figura como entrenador y como cliente recibe 403 forbidden", async () => {
      const entrenador = await sembrarEntrenador("sub-doble");
      await sembrarCliente(entrenador, "sub-doble");

      const respuesta = await pedirMe("sub-doble");

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
    });

    it("sin token responde 401", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await app.inject({ method: "GET", url: "/me" });

      expect(respuesta.statusCode).toBe(401);
    });

    it("HEAD /me sin token también responde 401", async () => {
      const respuesta = await app.inject({ method: "HEAD", url: "/me" });

      expect(respuesta.statusCode).toBe(401);
    });
  });

  describe("POST /clients/:clientId/invitations", () => {
    // Siete días en milisegundos, escrito a mano (ver POST /clients).
    const SIETE_DIAS_MS = 7 * 24 * 60 * 60 * 1000;

    /** Un entrenador con un cliente sin cuenta, al que ya se le dio su primera invitación. */
    async function darDeAlta(sub = `sub-entrenador-${randomUUID()}`) {
      const trainerId = await sembrarEntrenador(sub);
      const alta = await crearClienteConInvitacion(database.db, { trainerId, name: "Ana" });
      return { sub, trainerId, clientId: alta.clientId, codigoInicial: alta.code };
    }

    async function reemitir(sub: string, clientId: string, payload?: unknown) {
      return app.inject({
        method: "POST",
        url: `/clients/${clientId}/invitations`,
        headers: await conToken(sub),
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
    }

    async function hashesGuardados() {
      const filas = await database.db.selectFrom("invitations").select("code_hash").execute();
      return filas.map((fila) => fila.code_hash).sort();
    }

    const hashDe = (code: string) => createHash("sha256").update(code).digest("hex");

    it("el entrenador recibe un código nuevo: 201 y la invitación vence en 7 días (C13)", async () => {
      const { sub, clientId, codigoInicial } = await darDeAlta();

      const antes = Date.now();
      const respuesta = await reemitir(sub, clientId);
      const despues = Date.now();

      expect(respuesta.statusCode).toBe(201);
      const { code } = ReissueInvitationResponse.parse(respuesta.json());
      expect(respuesta.json()).toEqual({ code });
      expect(code).not.toBe(codigoInicial);
      const invitaciones = await database.db
        .selectFrom("invitations")
        .select(["client_id", "code_hash", "used_at", "expires_at"])
        .execute();
      expect(invitaciones).toHaveLength(1);
      expect(invitaciones[0]).toMatchObject({
        client_id: clientId,
        code_hash: hashDe(code),
        used_at: null,
      });
      const vence = invitaciones[0]?.expires_at.getTime() ?? 0;
      expect(vence).toBeGreaterThanOrEqual(antes + SIETE_DIAS_MS);
      expect(vence).toBeLessThanOrEqual(despues + SIETE_DIAS_MS);
    });

    it("reemitir otra vez borra la anterior: siempre queda una sola invitación (C13, D9)", async () => {
      const { sub, clientId } = await darDeAlta();

      const primera = ReissueInvitationResponse.parse((await reemitir(sub, clientId)).json());
      const segunda = ReissueInvitationResponse.parse((await reemitir(sub, clientId)).json());

      expect(segunda.code).not.toBe(primera.code);
      expect(await hashesGuardados()).toEqual([hashDe(segunda.code)]);
    });

    it("el código viejo responde 404 invitation_not_found y el nuevo se puede canjear (C13)", async () => {
      const { sub, clientId, codigoInicial } = await darDeAlta();
      const { code } = ReissueInvitationResponse.parse((await reemitir(sub, clientId)).json());

      const conElViejo = await app.inject({
        method: "POST",
        url: "/invitations/redeem",
        headers: await conToken("sub-ana"),
        payload: { code: codigoInicial },
      });
      const conElNuevo = await app.inject({
        method: "POST",
        url: "/invitations/redeem",
        headers: await conToken("sub-ana"),
        payload: { code },
      });

      expect(conElViejo.statusCode).toBe(404);
      expect(conElViejo.json()).toEqual({ error: "invitation_not_found" });
      expect(conElNuevo.statusCode).toBe(200);
      expect(conElNuevo.json()).toEqual({ clientId });
    });

    it("otro entrenador recibe 403 forbidden y no se escribe nada (C14)", async () => {
      const { clientId, codigoInicial } = await darDeAlta();
      await sembrarEntrenador("sub-intruso");

      const respuesta = await reemitir("sub-intruso", clientId);

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
      expect(await hashesGuardados()).toEqual([hashDe(codigoInicial)]);
    });

    it("el propio cliente, con su cuenta enlazada, recibe 403 forbidden y no se escribe nada (C14)", async () => {
      const trainerId = await sembrarEntrenador("sub-entrenador");
      const clientId = await sembrarCliente(trainerId, "sub-ana");

      const respuesta = await reemitir("sub-ana", clientId);

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
      expect(await contar("invitations")).toBe(0);
    });

    it("una cuenta sin perfil recibe 403 forbidden y no se escribe nada (C14)", async () => {
      const { clientId, codigoInicial } = await darDeAlta();

      const respuesta = await reemitir("sub-sin-perfil", clientId);

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
      expect(await hashesGuardados()).toEqual([hashDe(codigoInicial)]);
    });

    it("el entrenador de un cliente ya enlazado recibe 409 client_already_linked y no se escribe nada (C14)", async () => {
      const trainerId = await sembrarEntrenador("sub-entrenador");
      const clientId = await sembrarCliente(trainerId, "sub-ana");

      const respuesta = await reemitir("sub-entrenador", clientId);

      expect(respuesta.statusCode).toBe(409);
      expect(respuesta.json()).toEqual({ error: "client_already_linked" });
      expect(await contar("invitations")).toBe(0);
    });

    it("un cliente ajeno ya enlazado sigue pareciendo ajeno: 403 y no 409 (C14)", async () => {
      const dueno = await sembrarEntrenador("sub-dueno");
      const clientId = await sembrarCliente(dueno, "sub-ana");
      await sembrarEntrenador("sub-intruso");

      const respuesta = await reemitir("sub-intruso", clientId);

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
    });

    it("un cliente que no existe responde 403, igual que uno ajeno (C14)", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await reemitir("sub-entrenador", randomUUID());

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
    });

    it("un clientId que no es un uuid responde 403 y no 500", async () => {
      await sembrarEntrenador("sub-entrenador");

      const respuesta = await reemitir("sub-entrenador", "no-es-un-uuid");

      expect(respuesta.statusCode).toBe(403);
      expect(respuesta.json()).toEqual({ error: "forbidden" });
    });

    it("ignora el cuerpo: quién reemite sale del token y qué cliente, de la ruta (C14)", async () => {
      const { sub, trainerId, clientId } = await darDeAlta();
      const intruso = await sembrarEntrenador("sub-intruso");

      const delIntruso = await reemitir("sub-intruso", clientId, { trainerId, clientId });
      const delDueno = await reemitir(sub, clientId, {
        trainerId: intruso,
        clientId: randomUUID(),
      });

      expect(delIntruso.statusCode).toBe(403);
      expect(delDueno.statusCode).toBe(201);
      const { code } = ReissueInvitationResponse.parse(delDueno.json());
      expect(await hashesGuardados()).toEqual([hashDe(code)]);
    });

    it("ignora lo que venga en la URL: quién reemite sale del token (C14)", async () => {
      const { sub, clientId, codigoInicial } = await darDeAlta();
      await sembrarEntrenador("sub-intruso");

      const respuesta = await app.inject({
        method: "POST",
        url: `/clients/${clientId}/invitations?sub=${sub}`,
        headers: await conToken("sub-intruso"),
      });

      expect(respuesta.statusCode).toBe(403);
      expect(await hashesGuardados()).toEqual([hashDe(codigoInicial)]);
    });

    it("quien no es el entrenador no toma el bloqueo del cliente: responde sin esperar a quien lo tiene", async () => {
      // Si la petición de un entrenador ajeno llegara a bloquear la fila del cliente, bastaría
      // con repetirla para retrasar el canje y la reemisión de clientes que no son suyos.
      const { clientId } = await darDeAlta();
      await sembrarEntrenador("sub-intruso");

      const resultado = await database.db.transaction().execute(async (trx) => {
        await trx
          .selectFrom("clients")
          .select("id")
          .where("id", "=", clientId)
          .forUpdate()
          .execute();
        return Promise.race([
          reemitir("sub-intruso", clientId).then((respuesta) => respuesta.statusCode),
          new Promise<"bloqueado">((resolver) => setTimeout(() => resolver("bloqueado"), 1_500)),
        ]);
      });

      expect(resultado).toBe(403);
    });

    it("sin token responde 401 y no se escribe nada", async () => {
      const { clientId, codigoInicial } = await darDeAlta();

      const respuesta = await app.inject({
        method: "POST",
        url: `/clients/${clientId}/invitations`,
      });

      expect(respuesta.statusCode).toBe(401);
      expect(await hashesGuardados()).toEqual([hashDe(codigoInicial)]);
    });
  });
});
