import {
  type AccountErrorCode,
  type AccountErrorResponse,
  CreateClientRequest,
  type CreateClientResponse,
  type InvalidRequestResponse,
  type MeResponse,
  RedeemRequest,
  type RedeemResponse,
  type ReissueInvitationResponse,
  type TrainerResponse,
} from "@coachlink/contracts";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { subDe } from "../auth-guard.js";
import { decidir } from "../authorization.js";
import { entrenadorDelCliente, resolverPerfil } from "../authorization-db.js";
import { canjearInvitacion, type ResultadoCanje } from "../canje-db.js";
import { crearClienteConInvitacion, hacerseEntrenador, reemitirInvitacion } from "../cuentas-db.js";
import type { Database } from "../database.js";

const ClientId = z.uuid();

/** Cada resultado de un canje fallido, con su código HTTP y su error. Un código, un significado. */
const ERRORES_DE_CANJE = {
  codigo_invalido: [400, "invalid_code"],
  ya_tiene_perfil: [409, "already_has_profile"],
  no_encontrada: [404, "invitation_not_found"],
  expirada: [410, "invitation_expired"],
  ya_usada: [409, "invitation_already_used"],
} as const satisfies Record<
  Exclude<ResultadoCanje["resultado"], "canjeada">,
  readonly [number, AccountErrorCode]
>;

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

  // Cualquier cuenta con un código puede intentar canjearlo. No se autoriza antes con la matriz:
  // el canje decide con los datos bajo bloqueo y en el orden de la spec (D6): formato, perfil,
  // existencia, caducidad y uso. Un 403 previo cambiaría esas respuestas por otras. La cuenta sale
  // del token, nunca del cuerpo.
  app.post("/invitations/redeem", async (request, reply) => {
    const cuerpo = RedeemRequest.safeParse(request.body);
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

    const resultado = await canjearInvitacion(options.db, {
      sub: subDe(request),
      code: cuerpo.data.code,
    });

    if (resultado.resultado === "canjeada") {
      const respuesta: RedeemResponse = { clientId: resultado.clientId };
      return reply.code(200).send(respuesta);
    }
    const [estado, error] = ERRORES_DE_CANJE[resultado.resultado];
    const respuesta: AccountErrorResponse = { error };
    return reply.code(estado).send(respuesta);
  });

  // Quién eres según nuestras tablas, no según el token (C15). Una cuenta sin perfil recibe 404:
  // es lo normal tras registrarse y antes de elegir entre hacerse entrenador o canjear un código.
  // Una cuenta que figura como entrenador y como cliente no debería existir (los bloqueos lo
  // impiden): se trata como un error de permisos, no se adivina cuál de los dos es.
  app.get("/me", async (request, reply) => {
    const perfil = await resolverPerfil(options.db, subDe(request));

    switch (perfil.tipo) {
      case "entrenador": {
        const respuesta: MeResponse = { role: "trainer", trainerId: perfil.trainerId };
        return reply.code(200).send(respuesta);
      }
      case "cliente": {
        const respuesta: MeResponse = { role: "client", clientId: perfil.clientId };
        return reply.code(200).send(respuesta);
      }
      case "desconocido": {
        const respuesta: AccountErrorResponse = { error: "no_profile" };
        return reply.code(404).send(respuesta);
      }
      case "ambiguo": {
        const respuesta: AccountErrorResponse = { error: "forbidden" };
        return reply.code(403).send(respuesta);
      }
    }
  });

  // Solo el entrenador de ese cliente reemite, y solo mientras al cliente le falte enlazar su
  // cuenta (C13, C14). El cliente y el entrenador salen de la ruta y del token, nunca del cuerpo.
  // Un cliente ajeno, uno inexistente y un id que no es uuid dan lo mismo (403): no se revela cuáles
  // existen. La matriz decide antes de tocar nada para que quien no es el dueño no llegue a
  // bloquear la fila del cliente; la operación vuelve a comprobarlo ya con el bloqueo puesto.
  app.post("/clients/:clientId/invitations", async (request, reply) => {
    const prohibido = () => {
      const respuesta: AccountErrorResponse = { error: "forbidden" };
      return reply.code(403).send(respuesta);
    };

    const clientId = ClientId.safeParse((request.params as { clientId?: unknown }).clientId);
    if (!clientId.success) return prohibido();
    const perfil = await resolverPerfil(options.db, subDe(request));
    if (perfil.tipo !== "entrenador") return prohibido();
    const dueno = await entrenadorDelCliente(options.db, clientId.data);
    const permitido = decidir({
      perfil,
      accion: "reemitir-invitacion",
      clientId: clientId.data,
      entrenadorDelCliente: dueno,
    });
    if (!permitido) return prohibido();

    const resultado = await reemitirInvitacion(options.db, {
      trainerId: perfil.trainerId,
      clientId: clientId.data,
    });
    switch (resultado.resultado) {
      case "reemitida": {
        const respuesta: ReissueInvitationResponse = { code: resultado.code };
        return reply.code(201).send(respuesta);
      }
      case "cliente_no_es_tuyo":
        return prohibido();
      case "ya_vinculado": {
        const respuesta: AccountErrorResponse = { error: "client_already_linked" };
        return reply.code(409).send(respuesta);
      }
    }
  });
};
