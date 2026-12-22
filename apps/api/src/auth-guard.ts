import type { FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from "fastify";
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

export interface OpcionesDeGuardiaDeIdentidad {
  verificador: VerificadorDeToken;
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
 * Comprueba el token de la petición y devuelve el `sub`. Si no puede, ya ha respondido: 401 si
 * falta o no vale, 503 si no se pudo comprobar (el token podría ser bueno), y devuelve
 * `undefined`; quien llame debe terminar su hook sin seguir. Cualquier otro error se propaga
 * como 500 (falla cerrado, spec 005 D5). Es lo que comparten las dos guardias.
 */
async function identificar(
  request: FastifyRequest,
  reply: FastifyReply,
  verificador: VerificadorDeToken,
): Promise<string | undefined> {
  const token = ENCABEZADO_BEARER.exec(request.headers.authorization ?? "")?.[1];
  if (token === undefined) {
    reply.code(401).header("www-authenticate", "Bearer").send({ error: "unauthorized" });
    return undefined;
  }

  try {
    return (await verificador.verificar(token)).sub;
  } catch (error) {
    if (error instanceof TokenInvalido) {
      reply.code(401).header("www-authenticate", "Bearer").send({ error: "unauthorized" });
      return undefined;
    }
    if (error instanceof ProveedorNoDisponible) {
      request.log.error({ err: error }, "proveedor de autenticación no disponible");
      reply.code(503).send({ error: "auth_unavailable" });
      return undefined;
    }
    throw error;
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
    const sub = await identificar(request, reply, verificador);
    if (sub === undefined) return reply;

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

/** El `sub` de cada petición que pasó por la guardia de identidad. */
const SUB_DE_LA_PETICION = new WeakMap<FastifyRequest, string>();

/**
 * Guardia de las rutas de cuenta (spec 006, D7): solo comprueba quién eres, con las mismas
 * respuestas que la de cliente (401, 503, o 500 si algo falla). No interpreta la ruta ni mira
 * `clientId`: qué puedes hacer lo decide cada ruta, con su propia acción. Deja el `sub` a su
 * disposición con `subDe`.
 */
export function guardiaDeIdentidad({
  verificador,
}: OpcionesDeGuardiaDeIdentidad): onRequestAsyncHookHandler {
  return async (request, reply) => {
    const sub = await identificar(request, reply, verificador);
    if (sub === undefined) return reply;
    SUB_DE_LA_PETICION.set(request, sub);
  };
}

/**
 * El `sub` de quien hace la petición. Si la ruta se registró sin la guardia de identidad no hay
 * ninguno, y se lanza un error en lugar de devolver `undefined`: así una ruta mal montada falla
 * cerrado con un 500 y nunca llega a consultar la base con una identidad vacía.
 */
export function subDe(request: FastifyRequest): string {
  const sub = SUB_DE_LA_PETICION.get(request);
  if (sub === undefined) {
    throw new Error("la ruta no pasó por la guardia de identidad");
  }
  return sub;
}
