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
  corrects_device_op_id: string | null;
}

export interface TrainersTable {
  id: string;
  auth_user_id: string;
  created_at: Generated<Date>;
}

export interface ClientsTable {
  id: string;
  trainer_id: string;
  auth_user_id: string | null;
  created_at: Generated<Date>;
  name: string | null;
  email: string | null;
}

export interface InvitationsTable {
  id: string;
  client_id: string;
  code_hash: string;
  expires_at: Date;
  used_at: Date | null;
  created_at: Generated<Date>;
}

export interface DatabaseSchema {
  workout_logs: WorkoutLogsTable;
  trainers: TrainersTable;
  clients: ClientsTable;
  invitations: InvitationsTable;
}
