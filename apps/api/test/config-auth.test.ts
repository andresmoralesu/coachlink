import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const baseEnv = { DATABASE_URL: "postgresql://usuario:clave@localhost:5432/coachlink" };
const issuer = "https://ep-ejemplo.neonauth.c-9.us-east-2.aws.neon.tech";
const jwksUrl = `${issuer}/neondb/auth/.well-known/jwks.json`;

describe("loadConfig: autenticación (spec 005, PR C2)", () => {
  it("sin variables de autenticación no arranca y nombra las dos", () => {
    expect(() => loadConfig(baseEnv)).toThrow(/AUTH_JWKS_URL/);
    expect(() => loadConfig(baseEnv)).toThrow(/AUTH_ISSUER/);
  });

  it("con AUTH_JWKS_URL y AUTH_ISSUER, la configuración trae auth", () => {
    const config = loadConfig({ ...baseEnv, AUTH_JWKS_URL: jwksUrl, AUTH_ISSUER: issuer });

    expect(config.auth).toEqual({ jwksUrl, issuer });
  });

  it("si solo se define una de las dos, no arranca y nombra la que falta", () => {
    expect(() => loadConfig({ ...baseEnv, AUTH_JWKS_URL: jwksUrl })).toThrow(/AUTH_ISSUER/);
    expect(() => loadConfig({ ...baseEnv, AUTH_ISSUER: issuer })).toThrow(/AUTH_JWKS_URL/);
  });

  it.each([
    ["la Auth URL completa, con ruta", `${issuer}/neondb/auth`],
    ["el origen con barra final", `${issuer}/`],
    ["algo que no es una URL", "no-es-una-url"],
    ["un esquema que no es http(s)", "ftp://ejemplo.test"],
  ])("rechaza AUTH_ISSUER si es %s", (_caso, valor) => {
    expect(() => loadConfig({ ...baseEnv, AUTH_JWKS_URL: jwksUrl, AUTH_ISSUER: valor })).toThrow(
      /AUTH_ISSUER/,
    );
  });

  it.each([
    ["algo que no es una URL", "no-es-una-url"],
    ["un esquema que no es http(s)", "ftp://ejemplo.test/jwks.json"],
  ])("rechaza AUTH_JWKS_URL si es %s", (_caso, valor) => {
    expect(() => loadConfig({ ...baseEnv, AUTH_JWKS_URL: valor, AUTH_ISSUER: issuer })).toThrow(
      /AUTH_JWKS_URL/,
    );
  });

  it("en producción exige https, también en el JWKS", () => {
    const produccion = { ...baseEnv, NODE_ENV: "production" };

    expect(() =>
      loadConfig({
        ...produccion,
        AUTH_JWKS_URL: "http://auth.ejemplo.test/jwks.json",
        AUTH_ISSUER: issuer,
      }),
    ).toThrow(/AUTH_JWKS_URL/);
    expect(() =>
      loadConfig({
        ...produccion,
        AUTH_JWKS_URL: jwksUrl,
        AUTH_ISSUER: "http://auth.ejemplo.test",
      }),
    ).toThrow(/AUTH_ISSUER/);
  });

  it("fuera de producción acepta http, para apuntar a un proveedor local", () => {
    const config = loadConfig({
      ...baseEnv,
      AUTH_JWKS_URL: "http://localhost:4000/jwks.json",
      AUTH_ISSUER: "http://localhost:4000",
    });

    expect(config.auth).toEqual({
      jwksUrl: "http://localhost:4000/jwks.json",
      issuer: "http://localhost:4000",
    });
  });

  it("no revela el valor de las variables en el mensaje de error", () => {
    const attempt = () =>
      loadConfig({
        ...baseEnv,
        AUTH_JWKS_URL: jwksUrl,
        AUTH_ISSUER: `${issuer}/ruta-secreta-xyz`,
      });

    expect(attempt).toThrow(/AUTH_ISSUER/);
    expect(attempt).not.toThrow(/ruta-secreta-xyz/);
  });
});
