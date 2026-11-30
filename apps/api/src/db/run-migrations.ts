import type { Migrator } from "kysely/migration";

/** Aplica las migraciones pendientes. Lanza si alguna falla; devuelve los nombres aplicados. */
export async function runMigrations(migrator: Migrator): Promise<string[]> {
  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    throw new Error("falló la migración", { cause: error });
  }
  return (results ?? [])
    .filter((r) => r.status === "Success" && r.direction === "Up")
    .map((r) => r.migrationName);
}
