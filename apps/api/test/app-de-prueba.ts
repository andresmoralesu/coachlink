import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { createLocalJWKSet } from "jose";
import { sql } from "kysely";
import { z } from "zod";
import { buildApp } from "../src/app.js";
import { crearVerificador, type VerificadorDeToken } from "../src/auth.js";
import type { Database } from "../src/database.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

/**
 * Verificador de relleno para los tests de rutas públicas (/health y /ready): si alguna vez se
 * llamara, el test fallaría, porque esas rutas no deben pedir ni comprobar ningún token.
 */
export const verificadorNoUsado: VerificadorDeToken = {
  verificar: async () => {
    throw new Error("este test no debía verificar ningún token");
  },
};

const ENTRENADOR_DE_PRUEBA = "99999999-9999-4999-8999-999999999999";
const SUB_DEL_ENTRENADOR = "sub-entrenador-de-prueba";
/** El sub de las peticiones cuyo clientId no es un uuid: no hay cliente al que sembrar. */
const SUB_SIN_CLIENTE = "sub-sin-cliente";
const ClientId = z.uuid();

let auth: Promise<AuthDePrueba> | undefined;
/** Un solo par de claves por archivo de tests: generarlo cuesta unos milisegundos. */
function obtenerAuth(): Promise<AuthDePrueba> {
  auth ??= crearAuthDePrueba();
  return auth;
}

async function sembrarCliente(db: Database["db"], clientId: string, sub: string): Promise<void> {
  await sql`INSERT INTO trainers (id, auth_user_id)
    VALUES (${ENTRENADOR_DE_PRUEBA}, ${SUB_DEL_ENTRENADOR}) ON CONFLICT DO NOTHING`.execute(db);
  await sql`INSERT INTO clients (id, trainer_id, auth_user_id)
    VALUES (${clientId}, ${ENTRENADOR_DE_PRUEBA}, ${sub}) ON CONFLICT DO NOTHING`.execute(db);
}

export interface OpcionesDeLaAppDePrueba {
  /**
   * La base que usan las rutas y la guardia, si no es la misma `database`. Sirve para simular
   * un fallo sobre una base real, sin falsear lo que la guardia consulta.
   */
  db?: Database["db"];
}

/**
 * La app real, con la guardia real y un verificador real sobre claves de prueba, para los tests
 * que no tratan de autenticación sino de otra cosa (sincronización, validación, errores).
 *
 * Envuelve `app.inject`: antes de cada petición a /clients/<uuid>/... siembra a ese cliente en las
 * tablas y le pone un token válido. Una petición que ya trae `Authorization` no se toca. (Un hook
 * `onRequest` en la raíz no sirve: correría después del de la guardia, que se registra antes.)
 * Los tests de autenticación y autorización no usan este ayudante: construyen la app con
 * `buildApp` y siembran los datos ellos mismos.
 */
export async function crearAppDePrueba(
  database: Database,
  opciones: OpcionesDeLaAppDePrueba = {},
): Promise<FastifyInstance> {
  const emisor = await obtenerAuth();
  const app = buildApp({
    logLevel: "silent",
    version: "abc1234",
    database: { ping: () => database.ping(), db: opciones.db ?? database.db },
    verificador: crearVerificador({
      claves: createLocalJWKSet(emisor.jwks),
      issuer: emisor.issuer,
    }),
  });

  // Se guarda la promesa, no el hecho: con escritores concurrentes sobre el mismo cliente,
  // todos esperan a la misma siembra en lugar de adelantarse a ella.
  const sembrados = new Map<string, Promise<void>>();

  async function conCredenciales(peticion: InjectOptions): Promise<InjectOptions> {
    const yaTieneToken = Object.keys(peticion.headers ?? {}).some(
      (cabecera) => cabecera.toLowerCase() === "authorization",
    );
    if (yaTieneToken) return peticion;

    const clientId = /^\/clients\/([^/?]+)/.exec(String(peticion.url))?.[1];
    let sub = SUB_SIN_CLIENTE;
    if (clientId !== undefined && ClientId.safeParse(clientId).success) {
      sub = `sub-${clientId}`;
      if (!sembrados.has(clientId)) {
        sembrados.set(clientId, sembrarCliente(database.db, clientId, sub));
      }
      await sembrados.get(clientId);
    }
    const token = await emisor.firmar({ sub });
    return { ...peticion, headers: { ...peticion.headers, authorization: `Bearer ${token}` } };
  }

  const inyectar = app.inject.bind(app) as (
    peticion: InjectOptions,
  ) => Promise<LightMyRequestResponse>;
  app.inject = (async (peticion?: unknown) => {
    if (typeof peticion !== "object" || peticion === null) {
      throw new Error("crearAppDePrueba solo admite app.inject({ ... }) con un objeto");
    }
    return inyectar(await conCredenciales(peticion as InjectOptions));
  }) as typeof app.inject;
  return app;
}
