import { createLocalJWKSet, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { type AuthDePrueba, crearAuthDePrueba } from "./auth-helpers.js";

/** Verifica como lo hará el verificador real: contra el JWKS local, con emisor y audiencia. */
function verificar(auth: AuthDePrueba, token: string) {
  return jwtVerify(token, createLocalJWKSet(auth.jwks), {
    issuer: auth.issuer,
    audience: auth.issuer,
  });
}

describe("auth de prueba: tokens firmados con claves locales (spec 005, PR B)", () => {
  it("un token firmado verifica contra el JWKS local y tiene la forma del token real de Neon", async () => {
    const auth = await crearAuthDePrueba();
    const sub = "22222222-2222-4222-8222-222222222222";

    const token = await auth.firmar({ sub });

    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet(auth.jwks), {
      issuer: auth.issuer,
      audience: auth.issuer,
    });
    expect(protectedHeader.alg).toBe("EdDSA");
    expect(auth.jwks.keys.map((clave) => clave.kid)).toContain(protectedHeader.kid);
    expect(payload.sub).toBe(sub);
    expect(payload.role).toBe("authenticated");
    expect(payload.exp).toBe((payload.iat ?? 0) + 900);
  });

  it("un token caducado se rechaza por expiración", async () => {
    const auth = await crearAuthDePrueba();

    const token = await auth.firmar({ expiraEnSegundos: -3600 });

    await expect(verificar(auth, token)).rejects.toMatchObject({ code: "ERR_JWT_EXPIRED" });
  });

  it("un token con la Auth URL completa como emisor se rechaza: el emisor es solo el origen", async () => {
    const auth = await crearAuthDePrueba();

    const token = await auth.firmar({ issuer: `${auth.issuer}/neondb/auth` });

    await expect(verificar(auth, token)).rejects.toMatchObject({
      code: "ERR_JWT_CLAIM_VALIDATION_FAILED",
      claim: "iss",
    });
  });

  it("un token para otra audiencia se rechaza", async () => {
    const auth = await crearAuthDePrueba();

    const token = await auth.firmar({ audience: "https://otro-servicio.example.test" });

    await expect(verificar(auth, token)).rejects.toMatchObject({
      code: "ERR_JWT_CLAIM_VALIDATION_FAILED",
      claim: "aud",
    });
  });

  it("un token de otro proveedor se rechaza: su kid no está en el JWKS", async () => {
    const auth = await crearAuthDePrueba();
    const otro = await crearAuthDePrueba();

    const token = await otro.firmar();

    await expect(verificar(auth, token)).rejects.toMatchObject({
      code: "ERR_JWKS_NO_MATCHING_KEY",
    });
  });

  it("un token firmado con otra clave pero con el kid legítimo falla en la firma", async () => {
    const auth = await crearAuthDePrueba();
    const atacante = await crearAuthDePrueba();

    const token = await atacante.firmar({ kid: auth.kid });

    await expect(verificar(auth, token)).rejects.toMatchObject({
      code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
    });
  });

  it("con sub: null firma un token válido pero sin el claim sub", async () => {
    const auth = await crearAuthDePrueba();

    const token = await auth.firmar({ sub: null });

    const { payload } = await verificar(auth, token);
    expect(payload).not.toHaveProperty("sub");
  });
});
