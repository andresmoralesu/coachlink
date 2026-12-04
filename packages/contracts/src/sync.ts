import { z } from "zod";

/** Una operación de registro de entrenamiento hecha en el dispositivo. */
export const LogOp = z.object({
  /** Identificador de la operación, generado por el cliente: es la clave de idempotencia. */
  deviceOpId: z.uuid(),
  exercise: z.string().min(1).max(100),
  reps: z.number().int().min(1).max(1000),
  /** Como número, con como máximo dos decimales (la base guarda numeric(6,2)). */
  weightKg: z.number().min(0).max(9999.99).multipleOf(0.01),
  /** ISO 8601 con zona horaria: "2026-12-04T10:00:00-05:00" o "...Z". */
  performedAt: z.iso.datetime({ offset: true }),
});

export type LogOp = z.infer<typeof LogOp>;

/** Cuerpo de POST /clients/:clientId/logs: de 1 a 100 operaciones por petición. */
export const SyncPushRequest = z.object({
  ops: z.array(LogOp).min(1).max(100),
});

export type SyncPushRequest = z.infer<typeof SyncPushRequest>;

/** Cuerpo de las respuestas 400: dice qué campo de qué operación falló. */
export const InvalidRequestResponse = z.object({
  error: z.literal("invalid_request"),
  issues: z.array(z.object({ path: z.string(), message: z.string() })),
});

export type InvalidRequestResponse = z.infer<typeof InvalidRequestResponse>;

/** Resultado de una operación del lote, en el mismo orden en que se envió. */
export const SyncPushResult = z.object({
  deviceOpId: z.uuid(),
  /** `applied` si se insertó ahora; `duplicate` si ya existía (reintento). */
  status: z.enum(["applied", "duplicate"]),
  id: z.uuid(),
  /** Como texto: un bigint no cabe en un número de JavaScript sin perder precisión. */
  syncSeq: z.string().regex(/^\d+$/),
});

export const SyncPushResponse = z.object({
  results: z.array(SyncPushResult),
});

export type SyncPushResponse = z.infer<typeof SyncPushResponse>;
