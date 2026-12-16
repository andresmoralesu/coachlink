import { z } from "zod";

/**
 * Un origen puro: esquema y host, sin ruta ni barra final (`https://host`). Si no es ni una URL,
 * devuelve false en lugar de lanzar, para que el error lo dé la validación de URL.
 */
function esOrigenPuro(valor: string): boolean {
  return URL.canParse(valor) && new URL(valor).origin === valor;
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().min(1).default("0.0.0.0"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    // Cadena de conexión a Postgres (Neon). Es un secreto: nunca va en logs ni en mensajes de error.
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // SHA del commit desplegado. Render lo inyecta como RENDER_GIT_COMMIT.
    RENDER_GIT_COMMIT: z.string().min(1).optional(),
    GIT_SHA: z.string().min(1).optional(),
    // Autenticación (spec 005). Van en pareja: o están las dos o ninguna. Serán obligatorias
    // cuando las rutas queden protegidas (PR F), una vez puestas en Render.
    AUTH_JWKS_URL: z.url({ protocol: /^https?$/ }).optional(),
    // El `iss` del token de Neon es solo el origen, sin la ruta `/neondb/auth` de la Auth URL.
    AUTH_ISSUER: z
      .url({ protocol: /^https?$/ })
      .refine(esOrigenPuro, "debe ser solo el origen (https://host), sin ruta ni barra final")
      .optional(),
  })
  .superRefine((env, contexto) => {
    if (env.AUTH_JWKS_URL && !env.AUTH_ISSUER) {
      contexto.addIssue({
        code: "custom",
        path: ["AUTH_ISSUER"],
        message: "es obligatoria si se define AUTH_JWKS_URL",
      });
    }
    if (env.AUTH_ISSUER && !env.AUTH_JWKS_URL) {
      contexto.addIssue({
        code: "custom",
        path: ["AUTH_JWKS_URL"],
        message: "es obligatoria si se define AUTH_ISSUER",
      });
    }
    if (env.NODE_ENV === "production") {
      for (const variable of ["AUTH_JWKS_URL", "AUTH_ISSUER"] as const) {
        if (env[variable]?.startsWith("http://")) {
          contexto.addIssue({
            code: "custom",
            path: [variable],
            message: "debe usar https en producción",
          });
        }
      }
    }
  });

export interface Config {
  nodeEnv: "development" | "test" | "production";
  port: number;
  host: string;
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  databaseUrl: string;
  version: string;
  /** Presente solo si se configuró el proveedor de autenticación. */
  auth?: { jwksUrl: string; issuer: string };
}

/**
 * Valida las variables de entorno y falla de inmediato (fail fast) con un
 * mensaje claro si alguna es inválida. Sin valores "por si acaso" silenciosos.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `- ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Configuración inválida:\n${problems}`);
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    version: e.RENDER_GIT_COMMIT ?? e.GIT_SHA ?? "dev",
    ...(e.AUTH_JWKS_URL && e.AUTH_ISSUER
      ? { auth: { jwksUrl: e.AUTH_JWKS_URL, issuer: e.AUTH_ISSUER } }
      : {}),
  };
}
