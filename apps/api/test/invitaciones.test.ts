import { describe, expect, it } from "vitest";
import { generarCodigo, hashCodigo } from "../src/invitaciones.js";

describe("códigos de invitación (spec 006, D3)", () => {
  it("el código tiene 256 bits de azar en base64url: 43 caracteres sin relleno", () => {
    const { code } = generarCodigo();

    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("el hash es SHA-256 en hexadecimal, como exige el CHECK de la migración 005", () => {
    const { codeHash } = generarCodigo();

    expect(codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hashCodigo coincide con el vector conocido de SHA-256", () => {
    expect(hashCodigo("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("el hash devuelto es el del código devuelto, y el código no se guarda en él", () => {
    const { code, codeHash } = generarCodigo();

    expect(codeHash).toBe(hashCodigo(code));
    expect(codeHash).not.toContain(code);
  });

  it("dos códigos generados seguidos no se repiten", () => {
    const codigos = new Set(Array.from({ length: 50 }, () => generarCodigo().code));

    expect(codigos.size).toBe(50);
  });
});
