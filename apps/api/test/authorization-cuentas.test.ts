import { describe, expect, it } from "vitest";
import { type Accion, decidir, type Perfil } from "../src/authorization.js";

const clienteA = "11111111-1111-4111-8111-111111111111";
const entrenadorX = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const entrenadorY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const crearEntrenador: Accion = "crear-entrenador";
const crearCliente: Accion = "crear-cliente";
const canjear: Accion = "canjear-invitacion";
const reemitir: Accion = "reemitir-invitacion";

const desconocido: Perfil = { tipo: "desconocido" };
const cliente: Perfil = { tipo: "cliente", clientId: clienteA };
const entrenador: Perfil = { tipo: "entrenador", trainerId: entrenadorX };
const ambiguo: Perfil = { tipo: "ambiguo" };

/** Las acciones de cuenta no llevan cliente; las de cliente pueden llevarlo. */
function pedir(
  perfil: Perfil,
  accion: Accion,
  datos: { clientId?: string; entrenadorDelCliente?: string | null } = {},
): boolean {
  return decidir({ perfil, accion, ...datos });
}

describe("decidir: acciones de cuenta (spec 006, PR B)", () => {
  // Quién puede intentar cada acción. Que un perfil que no puede reciba 409 y no 403 (C3, C10)
  // lo decide la operación, que ve los datos; la matriz solo dice quién puede intentar.
  describe.each([
    {
      accion: crearEntrenador,
      // El entrenador puede intentarlo otra vez: es el reintento idempotente (C2).
      permitidos: ["desconocido", "entrenador"],
    },
    {
      accion: crearCliente,
      permitidos: ["entrenador"],
    },
    {
      accion: canjear,
      // El cliente puede intentarlo otra vez: es el reintento idempotente (C8).
      permitidos: ["desconocido", "cliente"],
    },
  ])("$accion", ({ accion, permitidos }) => {
    it.each([
      ["desconocido", desconocido],
      ["cliente", cliente],
      ["entrenador", entrenador],
      ["ambiguo", ambiguo],
    ])("%s", (nombre, perfil) => {
      expect(pedir(perfil, accion)).toBe(permitidos.includes(nombre));
    });
  });

  describe("reemitir una invitación", () => {
    it("el entrenador del cliente puede", () => {
      expect(
        pedir(entrenador, reemitir, { clientId: clienteA, entrenadorDelCliente: entrenadorX }),
      ).toBe(true);
    });

    it("otro entrenador no puede", () => {
      expect(
        pedir(entrenador, reemitir, { clientId: clienteA, entrenadorDelCliente: entrenadorY }),
      ).toBe(false);
    });

    it("no se reemite para un cliente que no existe", () => {
      expect(pedir(entrenador, reemitir, { clientId: clienteA, entrenadorDelCliente: null })).toBe(
        false,
      );
    });

    it("sin saber quién es el entrenador del cliente se niega", () => {
      expect(pedir(entrenador, reemitir, { clientId: clienteA })).toBe(false);
    });

    it("el propio cliente no puede, aunque sea su registro", () => {
      expect(
        pedir(cliente, reemitir, { clientId: clienteA, entrenadorDelCliente: entrenadorX }),
      ).toBe(false);
    });

    it.each([
      ["una identidad desconocida", desconocido],
      ["una identidad ambigua", ambiguo],
    ])("%s no puede", (_nombre, perfil) => {
      expect(
        pedir(perfil, reemitir, { clientId: clienteA, entrenadorDelCliente: entrenadorX }),
      ).toBe(false);
    });
  });

  describe("las acciones de cliente fallan cerradas si falta un dato", () => {
    it("un cliente no registra si no se dice en qué cliente", () => {
      expect(pedir(cliente, "registrar-entrenamiento")).toBe(false);
    });

    it("un entrenador no lee si no se dice quién es el entrenador del cliente", () => {
      expect(pedir(entrenador, "leer-entrenamientos", { clientId: clienteA })).toBe(false);
    });
  });
});
