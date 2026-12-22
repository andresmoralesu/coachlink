import Fastify, { type FastifyInstance } from "fastify";
import type { VerificadorDeToken } from "./auth.js";
import { guardiaDeCliente, guardiaDeIdentidad } from "./auth-guard.js";
import type { Config } from "./config.js";
import type { Database } from "./database.js";
import { cuentasRoutes } from "./routes/cuentas.js";
import { healthRoutes } from "./routes/health.js";
import { readyRoutes } from "./routes/ready.js";
import { syncRoutes } from "./routes/sync.js";

export type AppOptions = Pick<Config, "logLevel" | "version"> & {
  database: Pick<Database, "ping" | "db">;
  /** Comprueba el token de cada petición a las rutas de clientes: en producción, el verificador remoto de Neon. */
  verificador: VerificadorDeToken;
  /** Tiempo máximo de la consulta de /ready. Neon puede tardar unos segundos en despertar. */
  readyTimeoutMs?: number;
};

/** El código HTTP de un error: el de Fastify en los errores del cliente, 500 en cualquier otro. */
function statusDe(error: unknown): number {
  if (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
  ) {
    return error.statusCode;
  }
  return 500;
}

/**
 * Construye la app sin abrir ningún puerto: así los tests usan `app.inject`
 * y server.ts decide cuándo y dónde escuchar.
 */
export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({ logger: { level: options.logLevel } });

  // Un error del servidor nunca sale al cliente con su mensaje: puede traer el usuario,
  // el host o parte de una consulta. El detalle va al log. Los errores del cliente (4xx,
  // como un JSON mal formado) conservan el tratamiento por defecto de Fastify.
  app.setErrorHandler((error, request, reply) => {
    if (statusDe(error) >= 500) {
      request.log.error({ err: error }, "error no controlado");
      return reply.code(500).send({ error: "internal_error" });
    }
    return reply.send(error);
  });

  app.register(healthRoutes, { version: options.version });
  app.register(readyRoutes, {
    database: options.database,
    timeoutMs: options.readyTimeoutMs ?? 5_000,
  });
  // Las rutas con datos de clientes van detrás de la guardia (spec 005): quién eres (401, o 503
  // si no se puede comprobar) y qué puedes hacer sobre ese cliente (403). /health y /ready, no.
  // El hook vive dentro de un plugin sin fastify-plugin, así que solo protege lo registrado ahí.
  app.register(async (protegidas) => {
    protegidas.addHook(
      "onRequest",
      guardiaDeCliente({ verificador: options.verificador, db: options.database.db }),
    );
    protegidas.register(syncRoutes, { db: options.database.db });
  });
  // Las rutas de cuenta (spec 006) llevan la guardia de identidad: solo comprueban el token, y qué
  // puede hacer cada cuenta lo decide la ruta. Es un plugin aparte: no cuelgan de /clients/:clientId.
  app.register(async (cuentas) => {
    cuentas.addHook("onRequest", guardiaDeIdentidad({ verificador: options.verificador }));
    cuentas.register(cuentasRoutes, { db: options.database.db });
  });
  return app;
}
