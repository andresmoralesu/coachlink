import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { createLocalJWKSet } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { crearVerificador, ProveedorNoDisponible, type VerificadorDeToken } from "../src/auth.js";
import { guardiaDeIdentidad, subDe } from "../src/auth-guard.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

// La guardia de identidad (spec 006, D7) es la de las rutas de cuenta: comprueba quién eres y
// nada más. Qué puedes hacer lo decide cada ruta con su propia acción. No toca la base de datos.
describe("guardia de identidad (spec 006, D7)", () => {
  let auth: AuthDePrueba;
  let otroProveedor: AuthDePrueba;
  let verificador: VerificadorDeToken;
  let app: FastifyInstance;
  let rutaAlcanzada: number;

  beforeAll(async () => {
    auth = await crearAuthDePrueba();
    otroProveedor = await crearAuthDePrueba();
    verificador = crearVerificador({ claves: createLocalJWKSet(auth.jwks), issuer: auth.issuer });
  });

  afterEach(() => app.close());

  /** Una app mínima: la guardia de identidad y dos rutas que devuelven el sub que ven. */
  function appConGuardia(conVerificador: VerificadorDeToken): FastifyInstance {
    rutaAlcanzada = 0;
    app = Fastify();
    app.register(async (protegidas) => {
      protegidas.addHook("onRequest", guardiaDeIdentidad({ verificador: conVerificador }));
      protegidas.get("/quien-soy", async (request) => {
        rutaAlcanzada += 1;
        return { sub: subDe(request) };
      });
      // Con un parámetro que parece un clientId: esta guardia no lo interpreta.
      protegidas.get("/clients/:clientId/algo", async (request) => {
        rutaAlcanzada += 1;
        return { sub: subDe(request) };
      });
    });
    return app;
  }

  it("sin cabecera Authorization responde 401 con www-authenticate y no llega a la ruta", async () => {
    appConGuardia(verificador);

    const respuesta = await app.inject({ method: "GET", url: "/quien-soy" });

    expect(respuesta.statusCode).toBe(401);
    expect(respuesta.headers["www-authenticate"]).toBe("Bearer");
    expect(respuesta.json()).toEqual({ error: "unauthorized" });
    expect(rutaAlcanzada).toBe(0);
  });

  it("un token firmado por otro proveedor responde 401", async () => {
    appConGuardia(verificador);
    const token = await otroProveedor.firmar({ sub: "sub-intruso" });

    const respuesta = await app.inject({
      method: "GET",
      url: "/quien-soy",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(respuesta.statusCode).toBe(401);
    expect(respuesta.json()).toEqual({ error: "unauthorized" });
    expect(rutaAlcanzada).toBe(0);
  });

  it("un token caducado responde 401", async () => {
    appConGuardia(verificador);
    const token = await auth.firmar({ sub: "sub-ana", expiraEnSegundos: -3600 });

    const respuesta = await app.inject({
      method: "GET",
      url: "/quien-soy",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(respuesta.statusCode).toBe(401);
    expect(rutaAlcanzada).toBe(0);
  });

  it("si el proveedor no está disponible responde 503 y no 401: el token podría ser bueno", async () => {
    appConGuardia({
      verificar: async () => {
        throw new ProveedorNoDisponible();
      },
    });

    const respuesta = await app.inject({
      method: "GET",
      url: "/quien-soy",
      headers: { authorization: "Bearer cualquier-cosa" },
    });

    expect(respuesta.statusCode).toBe(503);
    expect(respuesta.json()).toEqual({ error: "auth_unavailable" });
    expect(rutaAlcanzada).toBe(0);
  });

  it("falla cerrado: un error inesperado del verificador es un 500 y la ruta no se alcanza", async () => {
    let llamadas = 0;
    appConGuardia({
      verificar: async () => {
        llamadas += 1;
        throw new Error("fallo nuestro");
      },
    });

    const respuesta = await app.inject({
      method: "GET",
      url: "/quien-soy",
      headers: { authorization: "Bearer cualquier-cosa" },
    });

    // Se comprueba que el verificador sí se llamó: un 500 por cualquier otro motivo no vale.
    expect(llamadas).toBe(1);
    expect(respuesta.statusCode).toBe(500);
    expect(rutaAlcanzada).toBe(0);
  });

  it("un token válido deja pasar y la ruta ve el sub del token", async () => {
    appConGuardia(verificador);
    const token = await auth.firmar({ sub: "sub-ana" });

    const respuesta = await app.inject({
      method: "GET",
      url: "/quien-soy",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(respuesta.statusCode).toBe(200);
    expect(respuesta.json()).toEqual({ sub: "sub-ana" });
    expect(rutaAlcanzada).toBe(1);
  });

  it("el esquema Bearer no distingue mayúsculas", async () => {
    appConGuardia(verificador);
    const token = await auth.firmar({ sub: "sub-ana" });

    const respuesta = await app.inject({
      method: "GET",
      url: "/quien-soy",
      headers: { authorization: `bearer ${token}` },
    });

    expect(respuesta.statusCode).toBe(200);
    expect(respuesta.json()).toEqual({ sub: "sub-ana" });
  });

  it("no interpreta la ruta: un clientId que no es uuid pasa, porque qué puedes hacer lo decide cada ruta", async () => {
    appConGuardia(verificador);
    const token = await auth.firmar({ sub: "sub-ana" });

    const respuesta = await app.inject({
      method: "GET",
      url: "/clients/esto-no-es-un-uuid/algo",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(respuesta.statusCode).toBe(200);
    expect(respuesta.json()).toEqual({ sub: "sub-ana" });
  });

  // La guardia rechaza por sí misma lo que no es un `Bearer <token>`: no delega esa decisión en el
  // verificador. Con uno permisivo (como el que alguien podría poner en desarrollo), una petición
  // sin credenciales utilizables no debe pasar ni llegar a consultarlo.
  it.each([
    ["ninguna cabecera", undefined],
    ["un esquema que no es Bearer", "Basic dXNlcjpwYXNz"],
    ["Bearer sin token", "Bearer"],
    ["Bearer con dos tokens", "Bearer uno dos"],
    ["un prefijo antes de Bearer", "Token Bearer abc"],
  ])("con %s responde 401 por sí misma, sin consultar al verificador", async (_caso, cabecera) => {
    let llamadas = 0;
    appConGuardia({
      verificar: async () => {
        llamadas += 1;
        return { sub: "sub-cualquiera" };
      },
    });

    const respuesta = await app.inject({
      method: "GET",
      url: "/quien-soy",
      headers: cabecera === undefined ? {} : { authorization: cabecera },
    });

    expect(respuesta.statusCode).toBe(401);
    expect(llamadas).toBe(0);
    expect(rutaAlcanzada).toBe(0);
  });

  it("subDe falla cerrado si la petición no pasó por la guardia", () => {
    const sinGuardia = {} as FastifyRequest;

    expect(() => subDe(sinGuardia)).toThrow(/guardia de identidad/);
  });
});
