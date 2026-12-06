import type { Run, RunStatus, Task, TaskStatus } from '@shared/coreTypes';
import type { CoreDatabaseDocument } from '../../core/types/coreTypes';

export const PRE_EXECUTION_RELIABILITY_SCHEMA_VERSION = 9;

function timestamp(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

function normalizeTaskStatus(status: TaskStatus): TaskStatus {
  return status === 'PENDING' ? 'READY' : status;
}

function normalizeRunStatus(status: RunStatus): RunStatus {
  return status === 'COMPLETED' ? 'SUCCEEDED' : status;
}

/**
 * Adds deterministic Run timestamps and folds documented legacy aliases into
 * canonical states. Invalid legacy references are deliberately left visible
 * for post-migration validation instead of being silently repaired.
 */
export function migrateToPreExecutionReliabilitySchema(database: CoreDatabaseDocument): CoreDatabaseDocument {
  const tasks = database.tasks.map((task) => ({ ...task, status: normalizeTaskStatus(task.status) }));
  const runs = database.runs.map((run) => {
    const legacy = run as Run & Partial<{ createdAt: string; updatedAt: string }>;
    const task = tasks.find((candidate) => candidate.id === run.taskId);
    const createdAt = timestamp(legacy.createdAt) ?? timestamp(run.startedAt) ?? timestamp(run.endedAt) ?? timestamp(task?.createdAt) ?? '';
    const updatedAt = timestamp(legacy.updatedAt) ?? timestamp(run.endedAt) ?? timestamp(run.startedAt) ?? createdAt;
    const status = normalizeRunStatus(run.status);
    const requiresStartedAt = status !== 'CREATED';
    const terminal = status === 'SUCCEEDED' || status === 'FAILED' || status === 'CANCELLED';
    return {
      ...run,
      status,
      createdAt,
      updatedAt,
      startedAt: timestamp(run.startedAt) ?? (requiresStartedAt ? createdAt : null),
      endedAt: terminal ? timestamp(run.endedAt) ?? updatedAt : run.endedAt,
    };
  });
  return {
    ...database,
    schemaVersion: PRE_EXECUTION_RELIABILITY_SCHEMA_VERSION,
    tasks,
    runs,
  };
}
