import type { ColumnType, Generated } from "kysely";

export interface WorkoutLogsTable {
  id: string;
  client_id: string;
  device_op_id: string;
  exercise: string;
  reps: number;
  weight_kg: ColumnType<string, number, number>;
  performed_at: Date;
  updated_at: Generated<Date>;
  deleted_at: Date | null;
  sync_seq: Generated<string>;
}

export interface DatabaseSchema {
  workout_logs: WorkoutLogsTable;
}
