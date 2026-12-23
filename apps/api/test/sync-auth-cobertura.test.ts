import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { createLocalJWKSet } from "jose";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { crearVerificador, type VerificadorDeToken } from "../src/auth.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";
import { verificadorNoUsado } from "./app-de-prueba.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";
import { dbNoUsada } from "./helpers.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;

// Las únicas rutas que pueden responder sin token (spec 005, C6). Toda ruta nueva nace protegida:
// para hacerla pública hay que añadirla aquí a propósito, y esa línea se ve en la revisión.
const PUBLICAS = new Set(["GET /health", "HEAD /health", "GET /ready", "HEAD /ready"]);

// printRoutes anida las rutas que comparten prefijo: los hijos se imprimen relativos a su padre
// ("/clients" y debajo "/:clientId/logs"). Hay que reconstruir la URL completa con la profundidad.
function rutasDelArbol(arbol: string) {
  const prefijos: string[] = [];
  const rutas: { metodo: string; url: string }[] = [];
  for (const linea of arbol.split("\n")) {
    const m = /^((?:│ {3}| {4})*)(?:├── |└── )(\S+)(?: \(([^)]+)\))?$/u.exec(linea);
    if (!m || m[2] === undefined) continue;
    const profundidad = (m[1] ?? "").length / 4;
    prefijos.length = profundidad;
    const url = (prefijos[profundidad - 1] ?? "") + m[2];
    prefijos[profundidad] = url;
    for (const metodo of m[3]?.split(", ") ?? []) rutas.push({ metodo, url });
  }
  return rutas;
}

describe("C6: ninguna ruta se queda sin proteger (spec 005)", () => {
  it("toda ruta registrada responde 401 sin token, salvo las públicas declaradas", async () => {
    const app = buildApp({
      logLevel: "silent",
      version: "abc1234",
      database: { ping: () => Promise.resolve(), db: dbNoUsada },
      verificador: verificadorNoUsado,
    });
    await app.ready();

    // printRoutes ve todas las rutas de la aplicación arrancada, estén registradas donde estén:
    // en la raíz o dentro de un plugin.
    const rutas = rutasDelArbol(app.printRoutes({ commonPrefix: false }));
    const nombre = (r: { metodo: string; url: string }) => `${r.metodo} ${r.url}`;

    const protegidas = rutas.filter((r) => !PUBLICAS.has(nombre(r)));
    const publicas = rutas.filter((r) => PUBLICAS.has(nombre(r)));
    for (const ruta of protegidas) {
      const respuesta = await app.inject({
        method: ruta.metodo as "GET",
        url: ruta.url.replaceAll(/:\w+/g, randomUUID()),
      });
      expect(respuesta.statusCode, nombre(ruta)).toBe(401);
    }
    // Sin estos suelos, un cambio que dejara de registrar rutas haría pasar el test en vacío.
    expect(protegidas.map(nombre).sort()).toEqual([
      "GET /clients/:clientId/changes",
      "GET /me",
      "HEAD /clients/:clientId/changes",
      "HEAD /me",
      "POST /clients",
      "POST /clients/:clientId/invitations",
      "POST /clients/:clientId/logs",
      "POST /invitations/redeem",
      "POST /trainers",
    ]);

    expect(publicas.map(nombre).sort()).toEqual([...PUBLICAS].sort());

    // Y las públicas responden de verdad sin token: una guardia puesta en la raíz las taparía.
    for (const ruta of publicas) {
      const respuesta = await app.inject({ method: ruta.metodo as "GET", url: ruta.url });
      expect(respuesta.statusCode, nombre(ruta)).not.toBe(401);
    }
    await app.close();
  });
});

describe.skipIf(!url)("C15: revocar un vínculo surte efecto de inmediato (spec 005)", () => {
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

  async function crearEntrenador(authUserId: string) {
    const id = randomUUID();
    await sql`INSERT INTO trainers (id, auth_user_id) VALUES (${id}, ${authUserId})`.execute(
      database.db,
    );
    return id;
  }

  it("el entrenador pierde el acceso al cliente en cuanto deja de ser suyo, con el mismo token", async () => {
    const entrenadorA = await crearEntrenador("sub-entrenador-a");
    const entrenadorB = await crearEntrenador("sub-entrenador-b");
    const clientId = randomUUID();
    await sql`INSERT INTO clients (id, trainer_id, auth_user_id)
      VALUES (${clientId}, ${entrenadorA}, ${"sub-cliente"})`.execute(database.db);
    const tokenA = { authorization: `Bearer ${await auth.firmar({ sub: "sub-entrenador-a" })}` };
    const leer = () =>
      app.inject({ method: "GET", url: `/clients/${clientId}/changes`, headers: tokenA });

    expect((await leer()).statusCode).toBe(200);

    // El cliente pasa a otro entrenador: es la forma de "desvincular", porque trainer_id es
    // obligatorio. El token de A sigue vigente: lo único que cambia es la base de datos.
    await sql`UPDATE clients SET trainer_id = ${entrenadorB} WHERE id = ${clientId}`.execute(
      database.db,
    );

    expect((await leer()).statusCode).toBe(403);
    const tokenB = { authorization: `Bearer ${await auth.firmar({ sub: "sub-entrenador-b" })}` };
    const delNuevo = await app.inject({
      method: "GET",
      url: `/clients/${clientId}/changes`,
      headers: tokenB,
    });
    expect(delNuevo.statusCode).toBe(200);
  });
});
