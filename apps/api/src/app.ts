import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "./config.js";
import type { Database } from "./database.js";
import { healthRoutes } from "./routes/health.js";
import { readyRoutes } from "./routes/ready.js";
import { syncRoutes } from "./routes/sync.js";

export type AppOptions = Pick<Config, "logLevel" | "version"> & {
  database: Pick<Database, "ping" | "db">;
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
  app.register(syncRoutes, { db: options.database.db });
  return app;
}
