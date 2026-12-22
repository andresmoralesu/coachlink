import {
  type AccountErrorResponse,
  CreateClientRequest,
  type CreateClientResponse,
  type InvalidRequestResponse,
  type TrainerResponse,
} from "@coachlink/contracts";
import type { FastifyPluginAsync } from "fastify";
import { subDe } from "../auth-guard.js";
import { decidir } from "../authorization.js";
import { resolverPerfil } from "../authorization-db.js";
import { crearClienteConInvitacion, hacerseEntrenador } from "../cuentas-db.js";
import type { Database } from "../database.js";

export interface CuentasRoutesOptions {
  db: Database["db"];
}

/**
 * Rutas de cuentas e invitaciones (spec 006). Van detrás de la guardia de identidad, que solo
 * comprueba el token: qué puede hacer cada cuenta lo decide cada ruta, con la matriz de permisos
 * o, cuando hay que ver los datos bajo bloqueo, con la propia operación (D4, D7).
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

  // Solo un entrenador da de alta a sus clientes (C4, C5). Primero se decide quién puede (403) y
  // después se mira qué pide (400): quien no puede no averigua cómo es una petición válida. El
  // entrenador sale del token, nunca del cuerpo; el código solo se devuelve en esta respuesta.
  app.post("/clients", async (request, reply) => {
    const perfil = await resolverPerfil(options.db, subDe(request));
    if (perfil.tipo !== "entrenador" || !decidir({ perfil, accion: "crear-cliente" })) {
      const respuesta: AccountErrorResponse = { error: "forbidden" };
      return reply.code(403).send(respuesta);
    }

    const cuerpo = CreateClientRequest.safeParse(request.body);
    if (!cuerpo.success) {
      const respuesta: InvalidRequestResponse = {
        error: "invalid_request",
        issues: cuerpo.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      };
      return reply.code(400).send(respuesta);
    }

    const { clientId, code } = await crearClienteConInvitacion(options.db, {
      trainerId: perfil.trainerId,
      name: cuerpo.data.name,
      email: cuerpo.data.email,
    });
    const respuesta: CreateClientResponse = { clientId, code };
    return reply.code(201).send(respuesta);
  });
};
