import { afterEach, describe, expect, it } from "vitest";
import { crearVerificadorRemoto } from "../src/auth.js";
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
});
