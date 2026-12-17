import { describe, expect, it } from "vitest";
import { type Accion, decidir, type Perfil } from "../src/authorization.js";

const clienteA = "11111111-1111-4111-8111-111111111111";
const clienteB = "22222222-2222-4222-8222-222222222222";
const entrenadorX = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const entrenadorY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const registrar: Accion = "registrar-entrenamiento";
const leer: Accion = "leer-entrenamientos";

const cliente: Perfil = { tipo: "cliente", clientId: clienteA };
const entrenador: Perfil = { tipo: "entrenador", trainerId: entrenadorX };
const desconocido: Perfil = { tipo: "desconocido" };
const ambiguo: Perfil = { tipo: "ambiguo" };

describe("decidir: matriz de permisos (spec 005, PR E)", () => {
  describe("un cliente", () => {
    it.each([
      ["registrar", registrar],
      ["leer", leer],
    ])("puede %s en su propio cliente", (_nombre, accion) => {
      expect(
        decidir({ perfil: cliente, accion, clientId: clienteA, entrenadorDelCliente: entrenadorX }),
      ).toBe(true);
    });

    it.each([
      ["registrar", registrar],
      ["leer", leer],
    ])("no puede %s en el cliente de otro", (_nombre, accion) => {
      expect(
        decidir({ perfil: cliente, accion, clientId: clienteB, entrenadorDelCliente: entrenadorX }),
      ).toBe(false);
    });
  });

  describe("un entrenador", () => {
    it("puede leer los registros de un cliente suyo", () => {
      expect(
        decidir({
          perfil: entrenador,
          accion: leer,
          clientId: clienteA,
          entrenadorDelCliente: entrenadorX,
        }),
      ).toBe(true);
    });

    it("no puede leer los registros del cliente de otro entrenador", () => {
      expect(
        decidir({
          perfil: entrenador,
          accion: leer,
          clientId: clienteA,
          entrenadorDelCliente: entrenadorY,
        }),
      ).toBe(false);
    });

    it("no puede leer un cliente que no existe", () => {
      expect(
        decidir({
          perfil: entrenador,
          accion: leer,
          clientId: clienteA,
          entrenadorDelCliente: null,
        }),
      ).toBe(false);
    });

    it("nunca registra: el que registra es el cliente, aunque sea su cliente", () => {
      expect(
        decidir({
          perfil: entrenador,
          accion: registrar,
          clientId: clienteA,
          entrenadorDelCliente: entrenadorX,
        }),
      ).toBe(false);
    });

    it("no gana acceso porque su id coincida con el clientId pedido", () => {
      expect(
        decidir({
          perfil: entrenador,
          accion: leer,
          clientId: entrenadorX,
          entrenadorDelCliente: entrenadorY,
        }),
      ).toBe(false);
    });
  });

  describe("niega por defecto (spec 005 D4)", () => {
    it.each([
      ["una identidad desconocida", desconocido],
      ["una identidad que es entrenador y cliente a la vez", ambiguo],
    ])("%s no puede nada", (_nombre, perfil) => {
      for (const accion of [registrar, leer]) {
        expect(
          decidir({ perfil, accion, clientId: clienteA, entrenadorDelCliente: entrenadorX }),
        ).toBe(false);
      }
    });

    it.each([
      ["un cliente", cliente],
      ["un entrenador", entrenador],
    ])("%s no puede una acción que no existe", (_nombre, perfil) => {
      const inventada = "borrar-todo" as Accion;

      expect(
        decidir({
          perfil,
          accion: inventada,
          clientId: clienteA,
          entrenadorDelCliente: entrenadorX,
        }),
      ).toBe(false);
    });
  });
});
