import { errors, type JWTVerifyGetKey, jwtVerify } from "jose";

/** El token no es válido: mal formado, mal firmado, caducado o de otro emisor. */
export class TokenInvalido extends Error {
  constructor(options?: ErrorOptions) {
    super("token inválido", options);
    this.name = "TokenInvalido";
  }
}

/** Lo único que la API sabe de quien llama: quién es. Los permisos no salen del token. */
export interface Identidad {
  sub: string;
}

export interface VerificadorDeToken {
  verificar(token: string): Promise<Identidad>;
}

export interface OpcionesDelVerificador {
  /** De dónde salen las claves públicas: un JWKS local en tests, uno remoto en producción. */
  claves: JWTVerifyGetKey;
  /** El emisor, que en el token real de Neon es también la audiencia. */
  issuer: string;
}

/** Margen para relojes desincronizados entre este servidor y el del proveedor (spec 005, C2). */
const TOLERANCIA_DE_RELOJ_SEGUNDOS = 30;

/**
 * Los errores de jose que significan "este token no sirve". Es una lista cerrada a propósito:
 * cualquier otro error (red, JWKS mal formado, un fallo nuestro) no es culpa de quien llama y
 * se propaga tal cual en lugar de disfrazarse de un 401.
 */
const CODIGOS_DE_TOKEN_INVALIDO = new Set([
  "ERR_JWT_INVALID",
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
]);

function esProblemaDelToken(error: unknown): boolean {
  return error instanceof errors.JOSEError && CODIGOS_DE_TOKEN_INVALIDO.has(error.code);
}

export function crearVerificador({ claves, issuer }: OpcionesDelVerificador): VerificadorDeToken {
  return {
    async verificar(token) {
      try {
        const { payload } = await jwtVerify(token, claves, {
          issuer,
          audience: issuer,
          clockTolerance: TOLERANCIA_DE_RELOJ_SEGUNDOS,
        });
        // Un token sin sub, o con un sub que no es texto, no identifica a nadie.
        if (typeof payload.sub !== "string" || payload.sub === "") {
          throw new TokenInvalido();
        }
        return { sub: payload.sub };
      } catch (error) {
        if (esProblemaDelToken(error)) throw new TokenInvalido({ cause: error });
        throw error;
      }
    },
  };
}
