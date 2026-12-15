import { createLocalJWKSet } from "jose";
import { describe, expect, it } from "vitest";
import { crearVerificador, TokenInvalido } from "../src/auth.js";
import { crearAuthDePrueba } from "./auth-helpers.js";

async function verificadorConAuth() {
  const auth = await crearAuthDePrueba();
  const verificador = crearVerificador({
    claves: createLocalJWKSet(auth.jwks),
    issuer: auth.issuer,
  });
  return { auth, verificador };
}

describe("verificador de tokens: tolerancia de reloj (spec 005, C2)", () => {
  it("acepta un token que caducó hace 10 s: los relojes no están perfectamente sincronizados", async () => {
    const { auth, verificador } = await verificadorConAuth();
    const sub = "55555555-5555-4555-8555-555555555555";

    const token = await auth.firmar({ sub, expiraEnSegundos: -10 });

    await expect(verificador.verificar(token)).resolves.toEqual({ sub });
  });

  it("rechaza un token que caducó hace 60 s: la tolerancia es de 30 s, no ilimitada", async () => {
    const { auth, verificador } = await verificadorConAuth();

    const token = await auth.firmar({ expiraEnSegundos: -60 });

    await expect(verificador.verificar(token)).rejects.toBeInstanceOf(TokenInvalido);
  });
});
