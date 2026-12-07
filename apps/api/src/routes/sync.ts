import { randomUUID } from "node:crypto";
import {
  type InvalidRequestResponse,
  SyncChangesQuery,
  type SyncChangesResponse,
  SyncPushRequest,
  type SyncPushResponse,
} from "@coachlink/contracts";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { Database } from "../database.js";
import { bloquearCliente } from "../db/client-lock.js";

export interface SyncRoutesOptions {
  db: Database["db"];
}

const Params = z.object({ clientId: z.uuid() });

/** Rutas de sincronización (spec 003). */
export const syncRoutes: FastifyPluginAsync<SyncRoutesOptions> = async (app, options) => {
  app.post("/clients/:clientId/logs", async (request, reply) => {
    const params = Params.safeParse(request.params);
    const body = SyncPushRequest.safeParse(request.body);

    if (!params.success || !body.success) {
      const issues = [
        ...(params.success ? [] : params.error.issues),
        ...(body.success ? [] : body.error.issues),
      ].map((issue) => ({ path: issue.path.join("."), message: issue.message }));
      const respuesta: InvalidRequestResponse = { error: "invalid_request", issues };
      return reply.code(400).send(respuesta);
    }

    const { clientId } = params.data;

    // Una sola transacción: o entra todo el lote o no entra nada. Las operaciones se
    // insertan una por una y en orden, para que el sync_seq siga el orden del lote.
    const results = await options.db.transaction().execute(async (trx) => {
      await bloquearCliente(trx, clientId);
      const salida: SyncPushResponse["results"] = [];
      for (const op of body.data.ops) {
        const insertada = await trx
          .insertInto("workout_logs")
          .values({
            id: randomUUID(),
            client_id: clientId,
            device_op_id: op.deviceOpId,
            exercise: op.exercise,
            reps: op.reps,
            weight_kg: op.weightKg,
            performed_at: new Date(op.performedAt),
          })
          .onConflict((oc) => oc.columns(["client_id", "device_op_id"]).doNothing())
          .returning(["id", "sync_seq"])
          .executeTakeFirst();

        if (insertada) {
          salida.push({
            deviceOpId: op.deviceOpId,
            status: "applied",
            id: insertada.id,
            syncSeq: insertada.sync_seq,
          });
          continue;
        }

        // Ya existía (reintento): se devuelve lo que se guardó la primera vez.
        const existente = await trx
          .selectFrom("workout_logs")
          .select(["id", "sync_seq"])
          .where("client_id", "=", clientId)
          .where("device_op_id", "=", op.deviceOpId)
          .executeTakeFirstOrThrow();
        salida.push({
          deviceOpId: op.deviceOpId,
          status: "duplicate",
          id: existente.id,
          syncSeq: existente.sync_seq,
        });
      }
      return salida;
    });

    const respuesta: SyncPushResponse = { results };
    return respuesta;
  });

  app.get("/clients/:clientId/changes", async (request, reply) => {
    const params = Params.safeParse(request.params);
    const query = SyncChangesQuery.safeParse(request.query);

    if (!params.success || !query.success) {
      const issues = [
        ...(params.success ? [] : params.error.issues),
        ...(query.success ? [] : query.error.issues),
      ].map((issue) => ({ path: issue.path.join("."), message: issue.message }));
      const respuesta: InvalidRequestResponse = { error: "invalid_request", issues };
      return reply.code(400).send(respuesta);
    }

    const { clientId } = params.data;
    const { after, limit } = query.data;

    // Una sola consulta (una sola foto de la base): el lock del POST garantiza que, si una
    // fila con número n ya está confirmada, las de número menor del cliente también lo están
    // o se descartaron. Se pide una fila de más para saber si hay otra página sin hacer COUNT.
    const filas = await options.db
      .selectFrom("workout_logs")
      .select([
        "id",
        "device_op_id",
        "exercise",
        "reps",
        "weight_kg",
        "performed_at",
        "updated_at",
        "sync_seq",
      ])
      .where("client_id", "=", clientId)
      .where("sync_seq", ">", after)
      .orderBy("sync_seq")
      .limit(limit + 1)
      .execute();

    const pagina = filas.slice(0, limit);
    const respuesta: SyncChangesResponse = {
      changes: pagina.map((fila) => ({
        id: fila.id,
        deviceOpId: fila.device_op_id,
        exercise: fila.exercise,
        reps: fila.reps,
        // Postgres devuelve numeric como texto ("62.50"); el contrato pide un número JSON.
        weightKg: Number(fila.weight_kg),
        performedAt: new Date(fila.performed_at).toISOString(),
        updatedAt: new Date(fila.updated_at).toISOString(),
        syncSeq: fila.sync_seq,
        deletedAt: null,
      })),
      nextCursor: pagina.at(-1)?.sync_seq ?? after,
      hasMore: filas.length > limit,
    };
    return respuesta;
  });
};
