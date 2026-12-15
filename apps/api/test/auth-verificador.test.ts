import { createLocalJWKSet } from "jose";
import { describe, expect, it } from "vitest";
import { crearVerificador, TokenInvalido } from "../src/auth.js";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

type FabricaDeToken = (auth: AuthDePrueba, otro: AuthDePrueba) => Promise<string> | string;

const tokensInvalidos: Record<string, FabricaDeToken> = {
  "caducado hace una hora": (auth) => auth.firmar({ expiraEnSegundos: -3600 }),
  "con la Auth URL completa como emisor": (auth) =>
    auth.firmar({ issuer: `${auth.issuer}/neondb/auth` }),
  "para otra audiencia": (auth) => auth.firmar({ audience: "https://otro-servicio.example.test" }),
  "firmado por otro proveedor": (_auth, otro) => otro.firmar(),
  "firmado con otra clave y el kid legítimo": (auth, otro) => otro.firmar({ kid: auth.kid }),
  "sin el claim sub": (auth) => auth.firmar({ sub: null }),
  "con el claim sub vacío": (auth) => auth.firmar({ sub: "" }),
  "mal formado": () => "esto-no-es-un-jwt",
};

describe("verificador de tokens (spec 005, PR C1)", () => {
  it("un token válido devuelve solo la identidad: el sub, sin el claim role", async () => {
    const auth = await crearAuthDePrueba();
    const verificador = crearVerificador({
      claves: createLocalJWKSet(auth.jwks),
      issuer: auth.issuer,
    });
    const sub = "44444444-4444-4444-8444-444444444444";

    const identidad = await verificador.verificar(await auth.firmar({ sub }));

    expect(identidad).toEqual({ sub });
  });

  it.each(Object.entries(tokensInvalidos))(
    "un token %s se rechaza con TokenInvalido",
    async (_nombre, fabricar) => {
      const auth = await crearAuthDePrueba();
      const otro = await crearAuthDePrueba();
      const verificador = crearVerificador({
        claves: createLocalJWKSet(auth.jwks),
        issuer: auth.issuer,
      });

      const token = await fabricar(auth, otro);

      await expect(verificador.verificar(token)).rejects.toBeInstanceOf(TokenInvalido);
    },
  );
});
