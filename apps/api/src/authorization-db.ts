import type { Kysely } from "kysely";
import { type Accion, decidir, type Perfil } from "./authorization.js";
import type { DatabaseSchema } from "./db/schema.js";

type Db = Kysely<DatabaseSchema>;

/**
 * Averigua quién es el `sub` del token según nuestras tablas (spec 005 D1). Se busca por
 * `auth_user_id`, que es la identidad del proveedor, nunca por el id interno.
 */
export async function resolverPerfil(db: Db, sub: string): Promise<Perfil> {
  const [entrenador, cliente] = await Promise.all([
    db.selectFrom("trainers").select("id").where("auth_user_id", "=", sub).executeTakeFirst(),
    db.selectFrom("clients").select("id").where("auth_user_id", "=", sub).executeTakeFirst(),
  ]);

  if (entrenador && cliente) return { tipo: "ambiguo" };
  if (entrenador) return { tipo: "entrenador", trainerId: entrenador.id };
  if (cliente) return { tipo: "cliente", clientId: cliente.id };
  return { tipo: "desconocido" };
}

/** El entrenador del cliente, o null si el cliente no existe (decidir lo trata como negado). */
export async function entrenadorDelCliente(db: Db, clientId: string): Promise<string | null> {
  const fila = await db
    .selectFrom("clients")
    .select("trainer_id")
    .where("id", "=", clientId)
    .executeTakeFirst();
  return fila?.trainer_id ?? null;
}

export interface PeticionDeAutorizacion {
  sub: string;
  accion: Accion;
  clientId: string;
}

/** Resuelve quién es y de quién es el cliente, y deja la decisión a la función pura. */
export async function autorizar(
  db: Db,
  { sub, accion, clientId }: PeticionDeAutorizacion,
): Promise<boolean> {
  const [perfil, entrenador] = await Promise.all([
    resolverPerfil(db, sub),
    entrenadorDelCliente(db, clientId),
  ]);
  return decidir({ perfil, accion, clientId, entrenadorDelCliente: entrenador });
}
