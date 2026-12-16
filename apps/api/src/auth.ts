import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from "jose";

/** El token no es válido: mal formado, mal firmado, caducado o de otro emisor. */
export class TokenInvalido extends Error {
  constructor(options?: ErrorOptions) {
    super("token inválido", options);
    this.name = "TokenInvalido";
  }
}

/** Lo único que la API sabe de quien llama: quién es. Los permisos no salen del token. */
/**
 * No se pudo comprobar el token porque falló el proveedor (red caída, timeout, respuesta
 * rota) o algo nuestro, no porque el token sea malo. Quien llame debe negar el acceso
 * (falla cerrado) y contestar 503, nunca 401: el token podría ser perfectamente válido.
 */
export class ProveedorNoDisponible extends Error {
  constructor(options?: ErrorOptions) {
    super("proveedor de autenticación no disponible", options);
    this.name = "ProveedorNoDisponible";
  }
}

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

/**
 * El único algoritmo que Neon usa para firmar (EdDSA). Se fija aquí y no se deja a la cabecera
 * del token ni al resolvedor de claves: así un token HS256 o sin firma no puede colarse.
 */
const ALGORITMO_ACEPTADO = "EdDSA";

/** Margen para relojes desincronizados entre este servidor y el del proveedor (spec 005, C2). */
const TOLERANCIA_DE_RELOJ_SEGUNDOS = 30;

/**
 * Los errores de jose que solo puede causar un token malo o falsificado: caducado, de otro
 * emisor o audiencia, mal formado, con firma o algoritmo inválidos, o con un kid que no existe.
 * Es una lista cerrada a propósito: cualquier otro error (red, JWKS mal formado, claves
 * duplicadas, un token bien firmado con claims absurdos, un fallo nuestro) es culpa del
 * proveedor o nuestra, no de quien llama, y se convierte en ProveedorNoDisponible (503) en lugar de disfrazarse de 401.
 */
const CODIGOS_DE_TOKEN_INVALIDO = new Set([
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JOSE_ALG_NOT_ALLOWED",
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
          algorithms: [ALGORITMO_ACEPTADO],
          clockTolerance: TOLERANCIA_DE_RELOJ_SEGUNDOS,
        });
        // Un token sin sub, o con un sub que no es texto, no identifica a nadie.
        if (typeof payload.sub !== "string" || payload.sub === "") {
          throw new TokenInvalido();
        }
        return { sub: payload.sub };
      } catch (error) {
        if (error instanceof TokenInvalido) throw error;
        if (esProblemaDelToken(error)) throw new TokenInvalido({ cause: error });
        throw new ProveedorNoDisponible({ cause: error });
      }
    },
  };
}

export interface OpcionesDelVerificadorRemoto {
  /** La URL del JWKS del proveedor (`<Auth URL>/.well-known/jwks.json`). */
  jwksUrl: string;
  issuer: string;
  /**
   * Tiempo mínimo entre dos recargas del JWKS provocadas por un `kid` desconocido. El valor por
   * defecto (30 s, el de jose) frena a quien nos mande tokens con `kid` inventados para
   * martillear al proveedor. Solo los tests lo bajan.
   */
  cooldownMs?: number;
  /** Cuánto se espera la respuesta del proveedor antes de darla por perdida. Por defecto, 5 s. */
  timeoutMs?: number;
}

/** El verificador de producción: las claves se piden al JWKS del proveedor y se guardan en caché. */
export function crearVerificadorRemoto({
  jwksUrl,
  issuer,
  cooldownMs,
  timeoutMs,
}: OpcionesDelVerificadorRemoto): VerificadorDeToken {
  const claves = createRemoteJWKSet(new URL(jwksUrl), {
    cooldownDuration: cooldownMs,
    timeoutDuration: timeoutMs,
  });
  return crearVerificador({ claves, issuer });
}
