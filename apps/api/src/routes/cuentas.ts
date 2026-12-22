import type { AccountErrorResponse, TrainerResponse } from "@coachlink/contracts";
import type { FastifyPluginAsync } from "fastify";
import { subDe } from "../auth-guard.js";
import { hacerseEntrenador } from "../cuentas-db.js";
import type { Database } from "../database.js";

export interface CuentasRoutesOptions {
  db: Database["db"];
}

/**
 * Rutas de cuentas e invitaciones (spec 006). Van detrás de la guardia de identidad, que solo
 * comprueba el token: aquí no se decide con el rol, la decisión la toma cada operación sobre los
 * datos, con el bloqueo de la cuenta (D4).
 */
export const cuentasRoutes: FastifyPluginAsync<CuentasRoutesOptions> = async (app, options) => {
  // Cualquier cuenta sin perfil puede hacerse entrenador (D1). No lee el cuerpo: quién eres sale
  // del token, nunca de lo que envíe quien llama. Repetirlo devuelve el mismo entrenador (C2, D8).
  app.post("/trainers", async (request, reply) => {
    const resultado = await hacerseEntrenador(options.db, subDe(request));

    if (resultado.resultado === "ya_es_cliente") {
      const respuesta: AccountErrorResponse = { error: "already_has_profile" };
      return reply.code(409).send(respuesta);
    }

    const respuesta: TrainerResponse = { trainerId: resultado.trainerId };
    return reply.code(resultado.resultado === "creado" ? 201 : 200).send(respuesta);
  });
};
