import type { LogOp, SyncConflictField, SyncOpContent } from "@coachlink/contracts";

/** Las columnas de una fila de `workout_logs` que forman el contenido de una operación. */
export interface FilaContenido {
  exercise: string;
  reps: number;
  weight_kg: string;
  performed_at: Date;
  corrects_device_op_id: string | null;
}

// El orden de esta lista es el orden en que aparecen los campos distintos en un conflicto.
const CAMPOS: SyncConflictField[] = [
  "exercise",
  "reps",
  "weightKg",
  "performedAt",
  "correctsDeviceOpId",
];

/** El peso en centésimas: la base guarda numeric(6,2), así que no hay nada más fino que comparar. */
function aCentesimas(peso: number): number {
  return Math.round(peso * 100) / 100;
}

/**
 * El contenido de lo que ya está guardado, normalizado. Es el único punto donde se decide qué
 * significa "mismo contenido" (spec 004, C6): cualquier cambio en la regla se hace aquí.
 */
export function contenidoGuardado(fila: FilaContenido): SyncOpContent {
  return {
    exercise: fila.exercise,
    reps: fila.reps,
    // Postgres devuelve numeric como texto ("62.50").
    weightKg: aCentesimas(Number(fila.weight_kg)),
    // Date trunca a milisegundos, igual que al guardar: es la precisión efectiva del sistema.
    performedAt: new Date(fila.performed_at).toISOString(),
    correctsDeviceOpId: fila.corrects_device_op_id,
  };
}

/** El contenido de una operación recibida, normalizado igual que el guardado. */
export function contenidoRecibido(op: LogOp): SyncOpContent {
  return {
    exercise: op.exercise,
    reps: op.reps,
    weightKg: aCentesimas(op.weightKg),
    performedAt: new Date(op.performedAt).toISOString(),
    correctsDeviceOpId: op.correctsDeviceOpId,
  };
}

/** Los campos que difieren entre dos contenidos ya normalizados; vacío si son iguales. */
export function camposDistintos(
  guardado: SyncOpContent,
  recibido: SyncOpContent,
): SyncConflictField[] {
  return CAMPOS.filter((campo) => guardado[campo] !== recibido[campo]);
}
