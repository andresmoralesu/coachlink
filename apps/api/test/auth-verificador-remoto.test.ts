import { afterEach, describe, expect, it } from "vitest";
import { crearVerificadorRemoto, TokenInvalido } from "../src/auth.js";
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
