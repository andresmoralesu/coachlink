import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { canjearInvitacion } from "../src/canje-db.js";
import { crearClienteConInvitacion, reemitirInvitacion } from "../src/cuentas-db.js";
import { createDatabase, type Database } from "../src/database.js";
import { createMigrator } from "../src/db/migrator.js";

const url = process.env.DATABASE_URL ?? "";
const noop = () => undefined;
// Las fechas son literales a propósito: la invitación se crea el 18 y vence el 25 a las 12:00.
const creada = new Date("2026-12-18T12:00:00.000Z");
const venceEn = new Date("2026-12-25T12:00:00.000Z");
const antesDeVencer = new Date(venceEn.getTime() - 1);
const ahora = new Date("2026-12-19T09:00:00.000Z");
const inexistente = "A".repeat(43);

describe.skipIf(!url)("canjear una invitación (spec 006, PR C2)", () => {
  let database: Database;

  beforeAll(async () => {
    database = createDatabase(url, noop);
    expect((await createMigrator(database.db).migrateToLatest()).error).toBeUndefined();
  });

  // Destructivo: solo contra una base local o de CI, nunca contra la rama coachlink de Neon.
  beforeEach(async () => {
    await sql`TRUNCATE trainers CASCADE`.execute(database.db);
  });

  afterAll(async () => {
    await database.close();
  });

  async function crearEntrenador(authUserId: string = randomUUID()) {
    const id = randomUUID();
    await sql`INSERT INTO trainers (id, auth_user_id) VALUES (${id}, ${authUserId})`.execute(
      database.db,
    );
    return id;
  }

  function clienteInvitado(trainerId: string) {
    return crearClienteConInvitacion(database.db, { trainerId, name: "Ana", ahora: creada });
  }

  async function cuentaDelCliente(clientId: string) {
    const fila = await database.db
      .selectFrom("clients")
      .select("auth_user_id")
      .where("id", "=", clientId)
      .executeTakeFirstOrThrow();
    return fila.auth_user_id;
  }

  async function usoDeLaInvitacion(clientId: string) {
    const fila = await database.db
      .selectFrom("invitations")
      .select("used_at")
      .where("client_id", "=", clientId)
      .executeTakeFirstOrThrow();
    return fila.used_at;
  }

  describe("el camino feliz", () => {
    it("una cuenta sin perfil canjea un código válido y queda como ese cliente", async () => {
      const { clientId, code } = await clienteInvitado(await crearEntrenador());

      const resultado = await canjearInvitacion(database.db, { sub: "sub-ana", code, ahora });

      expect(resultado).toEqual({ resultado: "canjeada", clientId });
      expect(await cuentaDelCliente(clientId)).toBe("sub-ana");
      expect(await usoDeLaInvitacion(clientId)).toEqual(ahora);
    });

    it("repetir el canje con la misma cuenta y el mismo código devuelve el mismo cliente sin tocar nada", async () => {
      const { clientId, code } = await clienteInvitado(await crearEntrenador());
      await canjearInvitacion(database.db, { sub: "sub-ana", code, ahora });

      const reintento = await canjearInvitacion(database.db, {
        sub: "sub-ana",
        code,
        ahora: new Date(ahora.getTime() + 60_000),
      });

      expect(reintento).toEqual({ resultado: "canjeada", clientId });
      expect(await usoDeLaInvitacion(clientId)).toEqual(ahora);
    });

    it("el último instante antes de vencer todavía se puede canjear", async () => {
      const { code } = await clienteInvitado(await crearEntrenador());

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-ana",
        code,
        ahora: antesDeVencer,
      });

      expect(resultado.resultado).toBe("canjeada");
    });

    it("tras una reemisión el código nuevo canjea", async () => {
      const trainerId = await crearEntrenador();
      const { clientId } = await clienteInvitado(trainerId);
      const reemision = await reemitirInvitacion(database.db, { trainerId, clientId, ahora });
      if (reemision.resultado !== "reemitida") throw new Error("la reemisión debía funcionar");

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-ana",
        code: reemision.code,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "canjeada", clientId });
    });
  });

  describe("el orden de las comprobaciones: formato, perfil, existencia, caducidad, uso", () => {
    it.each(["", "abc", `${"a".repeat(42)}!`, "a".repeat(44)])(
      "un código con formato inválido (%j) se rechaza como codigo_invalido",
      async (code) => {
        const resultado = await canjearInvitacion(database.db, { sub: "sub-ana", code, ahora });

        expect(resultado).toEqual({ resultado: "codigo_invalido" });
      },
    );

    it("el formato se comprueba antes que el perfil: un entrenador con un código roto recibe codigo_invalido", async () => {
      await crearEntrenador("sub-entrenador");

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-entrenador",
        code: "abc",
        ahora,
      });

      expect(resultado).toEqual({ resultado: "codigo_invalido" });
    });

    it("un código con formato válido que no existe es no_encontrada", async () => {
      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-ana",
        code: inexistente,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "no_encontrada" });
    });

    it("el perfil se comprueba antes que la existencia: un entrenador con un código inexistente recibe ya_tiene_perfil", async () => {
      await crearEntrenador("sub-entrenador");

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-entrenador",
        code: inexistente,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "ya_tiene_perfil" });
    });

    it("en el mismo instante en que vence ya no vale: expirada", async () => {
      const { clientId, code } = await clienteInvitado(await crearEntrenador());

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-ana",
        code,
        ahora: venceEn,
      });

      expect(resultado).toEqual({ resultado: "expirada" });
      expect(await cuentaDelCliente(clientId)).toBeNull();
      expect(await usoDeLaInvitacion(clientId)).toBeNull();
    });

    it("la caducidad se comprueba antes que el uso: un código usado y vencido es expirada", async () => {
      const { code } = await clienteInvitado(await crearEntrenador());
      await canjearInvitacion(database.db, { sub: "sub-ana", code, ahora });

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-luis",
        code,
        ahora: venceEn,
      });

      expect(resultado).toEqual({ resultado: "expirada" });
    });

    it("un código ya usado por otra cuenta es ya_usada y el cliente sigue siendo de la primera", async () => {
      const { clientId, code } = await clienteInvitado(await crearEntrenador());
      await canjearInvitacion(database.db, { sub: "sub-ana", code, ahora });

      const resultado = await canjearInvitacion(database.db, { sub: "sub-luis", code, ahora });

      expect(resultado).toEqual({ resultado: "ya_usada" });
      expect(await cuentaDelCliente(clientId)).toBe("sub-ana");
    });
  });

  describe("quién no puede canjear", () => {
    it("un entrenador no puede canjear y la invitación queda sin usar", async () => {
      await crearEntrenador("sub-entrenador");
      const { clientId, code } = await clienteInvitado(await crearEntrenador());

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-entrenador",
        code,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "ya_tiene_perfil" });
      expect(await cuentaDelCliente(clientId)).toBeNull();
      expect(await usoDeLaInvitacion(clientId)).toBeNull();
    });

    it("una cuenta que ya es otro cliente no puede canjear una segunda invitación", async () => {
      const trainerId = await crearEntrenador();
      const primero = await clienteInvitado(trainerId);
      const segundo = await clienteInvitado(trainerId);
      await canjearInvitacion(database.db, { sub: "sub-ana", code: primero.code, ahora });

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-ana",
        code: segundo.code,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "ya_tiene_perfil" });
      expect(await cuentaDelCliente(segundo.clientId)).toBeNull();
      expect(await usoDeLaInvitacion(segundo.clientId)).toBeNull();
    });

    it("un código reemplazado por una reemisión ya no existe: no_encontrada", async () => {
      const trainerId = await crearEntrenador();
      const { clientId, code: viejo } = await clienteInvitado(trainerId);
      await reemitirInvitacion(database.db, { trainerId, clientId, ahora });

      const resultado = await canjearInvitacion(database.db, {
        sub: "sub-ana",
        code: viejo,
        ahora,
      });

      expect(resultado).toEqual({ resultado: "no_encontrada" });
    });
  });

  describe("concurrencia (spec 006, D4)", () => {
    // Se repiten varias rondas porque sin el bloqueo la carrera no se pierde siempre.
    it("la misma cuenta canjea a la vez dos códigos de dos clientes: solo uno vincula", async () => {
      for (let ronda = 0; ronda < 10; ronda++) {
        const trainerId = await crearEntrenador();
        const uno = await clienteInvitado(trainerId);
        const dos = await clienteInvitado(trainerId);
        const sub = `sub-doble-${ronda}`;

        const resultados = await Promise.all([
          canjearInvitacion(database.db, { sub, code: uno.code, ahora }),
          canjearInvitacion(database.db, { sub, code: dos.code, ahora }),
        ]);

        expect(resultados.map((r) => r.resultado).sort()).toEqual(["canjeada", "ya_tiene_perfil"]);
        const vinculados = await database.db
          .selectFrom("clients")
          .select("id")
          .where("auth_user_id", "=", sub)
          .execute();
        expect(vinculados).toHaveLength(1);
      }
    });

    it("dos cuentas canjean a la vez el mismo código: una gana y la otra recibe ya_usada", async () => {
      for (let ronda = 0; ronda < 10; ronda++) {
        const { clientId, code } = await clienteInvitado(await crearEntrenador());

        const resultados = await Promise.all([
          canjearInvitacion(database.db, { sub: `sub-a-${ronda}`, code, ahora }),
          canjearInvitacion(database.db, { sub: `sub-b-${ronda}`, code, ahora }),
        ]);

        expect(resultados.map((r) => r.resultado).sort()).toEqual(["canjeada", "ya_usada"]);
        const ganadora = await cuentaDelCliente(clientId);
        expect([`sub-a-${ronda}`, `sub-b-${ronda}`]).toContain(ganadora);
      }
    });

    it("reemitir y canjear a la vez no se bloquean entre sí y dejan un estado coherente", async () => {
      for (let ronda = 0; ronda < 20; ronda++) {
        const trainerId = await crearEntrenador();
        const { clientId, code } = await clienteInvitado(trainerId);

        const [canje, reemision] = await Promise.all([
          canjearInvitacion(database.db, { sub: `sub-carrera-${ronda}`, code, ahora }),
          reemitirInvitacion(database.db, { trainerId, clientId, ahora }),
        ]);

        // O gana el canje y la reemisión ya no procede, o gana la reemisión y el código viejo no existe.
        expect(["canjeada+ya_vinculado", "no_encontrada+reemitida"]).toContain(
          `${canje.resultado}+${reemision.resultado}`,
        );
      }
    });
  });
});
