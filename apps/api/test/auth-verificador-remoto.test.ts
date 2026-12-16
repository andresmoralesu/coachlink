import { afterEach, describe, expect, it } from "vitest";
import { crearVerificadorRemoto, ProveedorNoDisponible, TokenInvalido } from "../src/auth.js";
import { crearAuthDePrueba } from "./auth-helpers.js";
import { crearServidorDeJwks, type ServidorDeJwks } from "./jwks-server.js";

describe("verificador remoto: claves por HTTP (spec 005, PR C2)", () => {
  const servidores: ServidorDeJwks[] = [];

  afterEach(async () => {
    await Promise.all(servidores.splice(0).map((servidor) => servidor.cerrar()));
  });

  async function proveedor() {
    const auth = await crearAuthDePrueba();
    const servidor = await crearServidorDeJwks(auth.jwks);
    servidores.push(servidor);
    return { auth, servidor };
  }

  it("verifica un token con las claves que el proveedor publica por HTTP", async () => {
    const { auth, servidor } = await proveedor();
    const verificador = crearVerificadorRemoto({ jwksUrl: servidor.url, issuer: auth.issuer });
    const sub = "88888888-8888-4888-8888-888888888888";

    const identidad = await verificador.verificar(await auth.firmar({ sub }));

    expect(identidad).toEqual({ sub });
  });

  it("guarda las claves en caché: dos verificaciones piden el JWKS una sola vez", async () => {
    const { auth, servidor } = await proveedor();
    const verificador = crearVerificadorRemoto({ jwksUrl: servidor.url, issuer: auth.issuer });

    await verificador.verificar(await auth.firmar());
    await verificador.verificar(await auth.firmar());

    expect(servidor.peticiones()).toBe(1);
  });

  it("sigue la rotación de claves: acepta la clave nueva y rechaza la retirada", async () => {
    const { auth: antigua, servidor } = await proveedor();
    const nueva = await crearAuthDePrueba();
    const verificador = crearVerificadorRemoto({
      jwksUrl: servidor.url,
      issuer: antigua.issuer,
      cooldownMs: 0,
    });
    await verificador.verificar(await antigua.firmar());

    servidor.publicar(nueva.jwks);

    await expect(verificador.verificar(await nueva.firmar())).resolves.toBeDefined();
    await expect(verificador.verificar(await antigua.firmar())).rejects.toBeInstanceOf(
      TokenInvalido,
    );
  });
});

describe("verificador remoto: proveedor caído (falla cerrado, spec 005 D5)", () => {
  const servidores: ServidorDeJwks[] = [];

  afterEach(async () => {
    await Promise.all(servidores.splice(0).map((servidor) => servidor.cerrar()));
  });

  async function proveedor() {
    const auth = await crearAuthDePrueba();
    const servidor = await crearServidorDeJwks(auth.jwks);
    servidores.push(servidor);
    const verificador = crearVerificadorRemoto({
      jwksUrl: servidor.url,
      issuer: auth.issuer,
      timeoutMs: 200,
    });
    return { auth, servidor, verificador };
  }

  it("con el proveedor apagado y sin claves en caché, avisa de que no está disponible", async () => {
    const { auth, servidor, verificador } = await proveedor();
    await servidor.cerrar();

    const resultado = verificador.verificar(await auth.firmar());

    await expect(resultado).rejects.toBeInstanceOf(ProveedorNoDisponible);
    await expect(resultado).rejects.not.toBeInstanceOf(TokenInvalido);
  });

  it.each([
    ["responde 500", (s: ServidorDeJwks) => s.responder(500, "boom")],
    [
      "responde 200 con un cuerpo que no es JSON",
      (s: ServidorDeJwks) => s.responder(200, "<html>"),
    ],
    ["responde 200 con JSON que no es un JWKS", (s: ServidorDeJwks) => s.responder(200, '{"a":1}')],
    ["no contesta a tiempo", (s: ServidorDeJwks) => s.colgar()],
  ])("si el proveedor %s, avisa de que no está disponible", async (_caso, estropear) => {
    const { auth, servidor, verificador } = await proveedor();
    estropear(servidor);

    await expect(verificador.verificar(await auth.firmar())).rejects.toBeInstanceOf(
      ProveedorNoDisponible,
    );
  });

  it("no confunde un token inválido con un proveedor caído", async () => {
    const { auth, verificador } = await proveedor();

    await expect(
      verificador.verificar(await auth.firmar({ expiraEnSegundos: -3600 })),
    ).rejects.toBeInstanceOf(TokenInvalido);
  });

  it("con las claves ya en caché, un token válido sigue pasando aunque el proveedor caiga", async () => {
    const { auth, servidor, verificador } = await proveedor();
    await verificador.verificar(await auth.firmar());
    await servidor.cerrar();

    await expect(verificador.verificar(await auth.firmar())).resolves.toBeDefined();
  });
});
