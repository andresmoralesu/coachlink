import { buildApp } from "./app.js";
import { crearVerificadorRemoto } from "./auth.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./database.js";
import { createMigrator } from "./db/migrator.js";
import { runMigrations } from "./db/run-migrations.js";

const config = loadConfig();
const database = createDatabase(config.databaseUrl, (error) => {
  app.log.error({ err: error }, "error en el pool de la base de datos");
});
const verificador = crearVerificadorRemoto({
  jwksUrl: config.auth.jwksUrl,
  issuer: config.auth.issuer,
});
const app = buildApp({ ...config, database, verificador });

// Cierre ordenado: Render envía SIGTERM al reemplazar o detener el servicio.
async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, "apagando");
  try {
    await app.close();
    await database.close();
    process.exit(0);
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// Migrar antes de escuchar: si falla, el proceso sale con 1 y Render conserva
// la versión anterior. El log lleva el error, nunca la configuración.
try {
  const applied = await runMigrations(createMigrator(database.db));
  app.log.info({ applied }, "migraciones al día");
} catch (error) {
  app.log.error({ err: error }, "falló la migración; el servidor no arranca");
  process.exit(1);
}

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
