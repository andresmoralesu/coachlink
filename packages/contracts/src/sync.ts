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
