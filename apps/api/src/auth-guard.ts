import type { onRequestAsyncHookHandler } from "fastify";
import type { Kysely } from "kysely";
import { z } from "zod";
import { ProveedorNoDisponible, TokenInvalido, type VerificadorDeToken } from "./auth.js";
import type { Accion } from "./authorization.js";
import { autorizar } from "./authorization-db.js";
import type { DatabaseSchema } from "./db/schema.js";

export interface OpcionesDeGuardia {
  verificador: VerificadorDeToken;
  db: Kysely<DatabaseSchema>;
}

const ClientId = z.uuid();

/** El token va en `Authorization: Bearer <token>`; el esquema no distingue mayúsculas (RFC 7235). */
const ENCABEZADO_BEARER = /^Bearer +(\S+)$/i;

/** Qué acción de la matriz de permisos es cada método. Los demás no tienen acción: se niegan. */
function accionDelMetodo(metodo: string): Accion | null {
  switch (metodo) {
    case "POST":
      return "registrar-entrenamiento";
    case "GET":
      return "leer-entrenamientos";
    default:
      return null;
  }
}

/**
 * Guardia de las rutas /clients/:clientId/... (spec 005): quién eres (401, o 503 si no se puede
 * comprobar) y qué puedes hacer sobre ese cliente (403). Es un hook `onRequest`, así que corre
 * antes de leer el cuerpo y de validar nada: sin credenciales no se procesa la petición.
 *
 * Falla cerrado (D5): cualquier error que no sea un 401, un 503 o un 403 explícito se propaga
 * como 500 y la petición no llega a la ruta.
 */
export function guardiaDeCliente({
  verificador,
  db,
}: OpcionesDeGuardia): onRequestAsyncHookHandler {
  return async (request, reply) => {
    const token = ENCABEZADO_BEARER.exec(request.headers.authorization ?? "")?.[1];
    if (token === undefined) {
      return reply.code(401).header("www-authenticate", "Bearer").send({ error: "unauthorized" });
    }

    let sub: string;
    try {
      ({ sub } = await verificador.verificar(token));
    } catch (error) {
      if (error instanceof TokenInvalido) {
        return reply.code(401).header("www-authenticate", "Bearer").send({ error: "unauthorized" });
      }
      if (error instanceof ProveedorNoDisponible) {
        request.log.error({ err: error }, "proveedor de autenticación no disponible");
        return reply.code(503).send({ error: "auth_unavailable" });
      }
      throw error;
    }

    // Si no se puede autorizar, se niega (D4): un id que no es uuid no pertenece a nadie, y
    // consultarlo en la base daría un error de tipo en lugar de una respuesta.
    const clientId = ClientId.safeParse((request.params as { clientId?: unknown }).clientId);
    const accion = accionDelMetodo(request.method);
    if (!clientId.success || accion === null) {
      return reply.code(403).send({ error: "forbidden" });
    }

    if (!(await autorizar(db, { sub, accion, clientId: clientId.data }))) {
      return reply.code(403).send({ error: "forbidden" });
    }
  };
}
