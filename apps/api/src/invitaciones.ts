import { createHash, randomBytes } from "node:crypto";

/** Una invitación vale 7 días desde que se emite (spec 006 D3). */
export const VIGENCIA_INVITACION_MS = 7 * 24 * 60 * 60 * 1000;

export interface CodigoGenerado {
  /** El código en claro: solo existe aquí y en la respuesta que se lo muestra al entrenador. */
  code: string;
  /** Lo único que se guarda: SHA-256 en hexadecimal, que es lo que exige el CHECK de la base. */
  codeHash: string;
}

export function hashCodigo(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/** 32 bytes del generador seguro del sistema: 256 bits, imposibles de adivinar a ciegas. */
export function generarCodigo(): CodigoGenerado {
  const code = randomBytes(32).toString("base64url");
  return { code, codeHash: hashCodigo(code) };
}
