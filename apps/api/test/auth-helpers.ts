import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, type JSONWebKeySet, SignJWT } from "jose";

/**
 * Emisor de prueba. Como en el token real de Neon (spec 005, resultado del experimento),
 * es solo el origen del servicio de autenticación, sin el camino /neondb/auth, y la
 * audiencia es el mismo valor.
 */
export const EMISOR_DE_PRUEBA = "https://auth-de-prueba.example.test";

const SUB_POR_DEFECTO = "33333333-3333-4333-8333-333333333333";
const VIGENCIA_SEGUNDOS = 900;

export interface OpcionesDeToken {
  /** El sub del token. `null` firma un token válido pero sin el claim sub. */
  sub?: string | null;
  /** Segundos de vigencia desde la emisión. Negativo produce un token ya caducado. */
  expiraEnSegundos?: number;
  issuer?: string;
  audience?: string;
  /** El kid de la cabecera. Por defecto, el de esta instancia; otro simula un kid copiado. */
  kid?: string;
}

export interface AuthDePrueba {
  issuer: string;
  /** El kid de la clave que esta instancia publica en su JWKS. */
  kid: string;
  /** Las claves públicas, con la misma forma que publica el JWKS de Neon. */
  jwks: JSONWebKeySet;
  /** Firma un token con la clave privada de esta instancia. */
  firmar(opciones?: OpcionesDeToken): Promise<string>;
}

/** Un par de claves Ed25519 nuevo en memoria: cada llamada es un "proveedor" distinto. */
export async function crearAuthDePrueba(): Promise<AuthDePrueba> {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA");
  const kidPropio = randomUUID();
  const claveJwk = { ...(await exportJWK(publicKey)), alg: "EdDSA", kid: kidPropio };

  return {
    issuer: EMISOR_DE_PRUEBA,
    kid: kidPropio,
    jwks: { keys: [claveJwk] },
    async firmar({
      sub = SUB_POR_DEFECTO,
      expiraEnSegundos = VIGENCIA_SEGUNDOS,
      issuer = EMISOR_DE_PRUEBA,
      audience = EMISOR_DE_PRUEBA,
      kid = kidPropio,
    } = {}) {
      // Un solo "ahora" para iat y exp: con dos lecturas del reloj, un cambio de segundo
      // entre ambas haría que exp - iat no fuera exactamente lo pedido.
      const iat = Math.floor(Date.now() / 1000);
      const jwt = new SignJWT({ role: "authenticated" })
        .setProtectedHeader({ alg: "EdDSA", kid })
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt(iat)
        .setExpirationTime(iat + expiraEnSegundos);
      if (sub !== null) jwt.setSubject(sub);
      return jwt.sign(privateKey);
    },
  };
}
