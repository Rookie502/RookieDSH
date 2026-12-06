import type { CoreDatabaseDocument } from '../../core/types/coreTypes';
import type { CoreEvent, CoreMetadata, Run, Task } from '@shared/coreTypes';

export const OPERATIONAL_SCHEMA_VERSION = 8;

function normalizeMetadata(value: unknown): CoreMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const result: CoreMetadata = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean' || item === null) result[key] = item;
  }
  return result;
}

function normalizeTask(task: Task, metadata: Record<string, CoreMetadata>): Task {
  const legacy = task as Task & Partial<{ priority: Task['priority']; policy: CoreMetadata; metadata: CoreMetadata }>;
  return {
    ...task,
    priority: legacy.priority === 'LOW' || legacy.priority === 'HIGH' || legacy.priority === 'URGENT' ? legacy.priority : 'NORMAL',
    policy: normalizeMetadata(legacy.policy),
    metadata: normalizeMetadata(legacy.metadata ?? metadata[task.id]),
    runtimeId: typeof task.runtimeId === 'string' ? task.runtimeId : null,
    modelBindingId: typeof task.modelBindingId === 'string' ? task.modelBindingId : null,
  };
}

function normalizeRun(run: Run, tasks: Task[], metadata: Record<string, CoreMetadata>): Run {
  const legacy = run as Run & Partial<{
    workspaceId: string;
    modelBindingId: string | null;
    nativeSessionId: string;
    nativeThreadId: string;
    resultSummary: string | null;
    metadata: CoreMetadata;
  }>;
  const task = tasks.find((candidate) => candidate.id === run.taskId);
  return {
    ...run,
    workspaceId: legacy.workspaceId ?? task?.workspaceId ?? '',
    modelBindingId: typeof legacy.modelBindingId === 'string' ? legacy.modelBindingId : null,
    nativeSessionId: legacy.nativeSessionId,
    nativeThreadId: legacy.nativeThreadId,
    resultSummary: typeof legacy.resultSummary === 'string' ? legacy.resultSummary : null,
    metadata: normalizeMetadata(legacy.metadata ?? metadata[run.id]),
  };
}

function normalizeEvent(event: CoreEvent): CoreEvent {
  const legacy = event as CoreEvent & Partial<{ entityId: string | null; severity: CoreEvent['severity'] }>;
  return {
    ...event,
    entityId: typeof legacy.entityId === 'string' ? legacy.entityId : null,
    severity: legacy.severity === 'SUCCESS' || legacy.severity === 'WARNING' || legacy.severity === 'ERROR' ? legacy.severity : 'INFO',
  };
}

export function migrateToOperationalFoundationSchema(database: CoreDatabaseDocument): CoreDatabaseDocument {
  const taskMetadata = database.taskMetadata ?? {};
  const runMetadata = database.runMetadata ?? {};
  const tasks = database.tasks.map((task) => normalizeTask(task, taskMetadata));
  const runs = database.runs.map((run) => normalizeRun(run, tasks, runMetadata));
  return {
    ...database,
    schemaVersion: OPERATIONAL_SCHEMA_VERSION,
    tasks,
    runs,
    events: database.events.map(normalizeEvent),
    taskMetadata: Object.fromEntries(tasks.map((task) => [task.id, task.metadata])),
    runMetadata: Object.fromEntries(runs.map((run) => [run.id, run.metadata])),
  };
}
