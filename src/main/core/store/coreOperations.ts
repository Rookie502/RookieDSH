import type {
  CoreEvent,
  CoreEventInput,
  CoreOverview,
  CoreMetadata,
  Run,
  RunCreateInput,
  RunUpdateInput,
  Task,
  TaskCreateInput,
  TaskPriority,
  TaskStatus,
  TaskUpdateInput,
  Workspace,
  WorkspaceBindingInput,
  WorkspaceCreateInput,
  WorkspaceUpdateInput,
} from '@shared/coreTypes';
import type { CoreDatabaseDocument } from '../types/coreTypes';
import {
  OperationalConflictError,
  evaluateRunTransition,
  evaluateTaskTransition,
  isActiveRunStatus,
  isTerminalRunStatus,
  normalizeRunStatus,
  normalizeTaskStatus,
} from '../operations/lifecyclePolicy';
import { redactExternalValue } from '../../security/externalTextRedaction';

const CORE_EVENT_LIMIT = 5_000;
const TASK_STATUSES: readonly TaskStatus[] = ['DRAFT', 'READY', 'PENDING', 'RUNNING', 'WAITING', 'COMPLETED', 'FAILED', 'CANCELLED'];
const TASK_PRIORITIES: readonly TaskPriority[] = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
const RUNTIME_TYPES: readonly RunCreateInput['runtimeType'][] = ['dsh', 'codex', 'future'];
const RUN_STATUSES: readonly Run['status'][] = ['CREATED', 'PREPARING', 'RUNNING', 'WAITING_APPROVAL', 'SUCCEEDED', 'COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'];

export interface RecordMutationResult<T> {
  entity: T;
  outcome: 'APPLIED' | 'NO_OP';
}

export interface EventAppendResult {
  event: CoreEvent;
  created: boolean;
}

function sameMetadata(left: CoreMetadata, right: CoreMetadata): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function assertRuntimeReference(database: CoreDatabaseDocument, runtimeId: string | null | undefined): void {
  if (runtimeId && !database.runtimeInstances.some((runtime) => runtime.id === runtimeId)) {
    throw new OperationalConflictError('REFERENCE_NOT_FOUND', `Runtime not found: ${runtimeId}`, { reference: 'runtimeId', value: runtimeId });
  }
}

function assertModelBindingReference(database: CoreDatabaseDocument, modelBindingId: string | null | undefined): void {
  if (modelBindingId && !database.runtimeModelBindings.some((binding) => binding.id === modelBindingId)) {
    throw new OperationalConflictError('REFERENCE_NOT_FOUND', `Runtime model binding not found: ${modelBindingId}`, { reference: 'modelBindingId', value: modelBindingId });
  }
}

export function createWorkspaceRecord(
  database: CoreDatabaseDocument,
  input: WorkspaceCreateInput,
  id: string,
  timestamp: string,
): Workspace {
  const name = input.name.trim();
  const workspacePath = input.path.trim();
  if (!name) throw new Error('Workspace name is required.');
  if (!workspacePath) throw new Error('Workspace path is required.');

  const workspace: Workspace = {
    id,
    name,
    path: workspacePath,
    createdAt: timestamp,
    updatedAt: timestamp,
    metadata: input.metadata ?? {},
  };
  database.workspaces.push(workspace);
  return workspace;
}

export function deleteWorkspaceRecord(database: CoreDatabaseDocument, id: string): boolean {
  const index = database.workspaces.findIndex((workspace) => workspace.id === id);
  if (index < 0) return false;
  database.workspaces.splice(index, 1);
  return true;
}

export function updateWorkspaceRecord(
  database: CoreDatabaseDocument,
  id: string,
  input: WorkspaceUpdateInput,
  timestamp: string,
): Workspace {
  const workspace = database.workspaces.find((candidate) => candidate.id === id);
  if (!workspace) throw new Error(`Workspace not found: ${id}`);
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new Error('Workspace name is required.');
    workspace.name = name;
  }
  if (input.path !== undefined) {
    const workspacePath = input.path.trim();
    if (!workspacePath) throw new Error('Workspace path is required.');
    workspace.path = workspacePath;
  }
  if (input.metadata !== undefined) workspace.metadata = input.metadata;
  workspace.updatedAt = timestamp;
  return workspace;
}

export function bindWorkspaceRecord(
  database: CoreDatabaseDocument,
  id: string,
  input: WorkspaceBindingInput,
  timestamp: string,
): Workspace {
  const workspace = database.workspaces.find((candidate) => candidate.id === id);
  if (!workspace) throw new Error(`Workspace not found: ${id}`);
  assertRuntimeReference(database, input.runtimeId);
  if (input.modelEndpointId !== undefined && input.modelEndpointId !== null
    && !database.modelEndpoints.some((endpoint) => endpoint.id === input.modelEndpointId)) {
    throw new Error(`Model endpoint not found: ${input.modelEndpointId}`);
  }
  if (input.runtimeId !== undefined) workspace.runtimeId = input.runtimeId;
  if (input.modelEndpointId !== undefined) workspace.modelEndpointId = input.modelEndpointId;
  workspace.updatedAt = timestamp;
  return workspace;
}

export function createTaskRecord(
  database: CoreDatabaseDocument,
  input: TaskCreateInput,
  id: string,
  timestamp: string,
): Task {
  if (!database.workspaces.some((workspace) => workspace.id === input.workspaceId)) {
    throw new Error(`Workspace not found: ${input.workspaceId}`);
  }
  const title = input.title.trim();
  if (!title) throw new Error('Task title is required.');
  if (input.priority !== undefined && !TASK_PRIORITIES.includes(input.priority)) throw new Error(`Unsupported task priority: ${input.priority}`);
  assertRuntimeReference(database, input.runtimeId);
  assertModelBindingReference(database, input.modelBindingId);

  const task: Task = {
    id,
    workspaceId: input.workspaceId,
    title,
    description: input.description?.trim() ?? '',
    status: 'DRAFT',
    priority: input.priority ?? 'NORMAL',
    policy: input.policy ?? {},
    metadata: input.metadata ?? {},
    runtimeId: input.runtimeId ?? null,
    modelBindingId: input.modelBindingId ?? null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  database.tasks.push(task);
  database.taskMetadata ??= {};
  database.taskMetadata[task.id] = { ...task.metadata };
  return task;
}

export function updateTaskRecord(
  database: CoreDatabaseDocument,
  id: string,
  input: TaskUpdateInput,
  timestamp: string,
): RecordMutationResult<Task> {
  const task = database.tasks.find((candidate) => candidate.id === id);
  if (!task) throw new Error(`Task not found: ${id}`);
  let changed = false;
  let statusOutcome: 'APPLIED' | 'NO_OP' = 'NO_OP';
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) throw new Error('Task title is required.');
    if (task.title !== title) {
      task.title = title;
      changed = true;
    }
  }
  if (input.description !== undefined) {
    const description = input.description.trim();
    if (task.description !== description) {
      task.description = description;
      changed = true;
    }
  }
  if (input.status !== undefined) {
    if (!TASK_STATUSES.includes(input.status)) throw new Error(`Unsupported task status: ${input.status}`);
    const evaluated = evaluateTaskTransition(task, input.status, database.runs);
    if (evaluated === 'REJECTED') throw new Error('Rejected Task transitions must provide an operational conflict.');
    statusOutcome = evaluated;
    if (statusOutcome === 'APPLIED') {
      task.status = normalizeTaskStatus(input.status);
      changed = true;
    }
  }
  if (input.priority !== undefined) {
    if (!TASK_PRIORITIES.includes(input.priority)) throw new Error(`Unsupported task priority: ${input.priority}`);
    if (task.priority !== input.priority) {
      task.priority = input.priority;
      changed = true;
    }
  }
  if (input.policy !== undefined && !sameMetadata(task.policy, input.policy)) {
    task.policy = input.policy;
    changed = true;
  }
  if (input.metadata !== undefined && !sameMetadata(task.metadata, input.metadata)) {
    task.metadata = input.metadata;
    changed = true;
  }
  if (input.runtimeId !== undefined) {
    assertRuntimeReference(database, input.runtimeId);
    if (task.runtimeId !== input.runtimeId) {
      task.runtimeId = input.runtimeId;
      changed = true;
    }
  }
  if (input.modelBindingId !== undefined) {
    assertModelBindingReference(database, input.modelBindingId);
    if (task.modelBindingId !== input.modelBindingId) {
      task.modelBindingId = input.modelBindingId;
      changed = true;
    }
  }
  if (changed) {
    task.updatedAt = timestamp;
    database.taskMetadata ??= {};
    database.taskMetadata[task.id] = { ...task.metadata };
  }
  return { entity: task, outcome: changed ? 'APPLIED' : statusOutcome };
}

export function updateTaskStatusRecord(
  database: CoreDatabaseDocument,
  id: string,
  status: TaskStatus,
  timestamp: string,
): RecordMutationResult<Task> {
  return updateTaskRecord(database, id, { status }, timestamp);
}

export function createRunRecord(
  database: CoreDatabaseDocument,
  input: RunCreateInput,
  id: string,
  timestamp: string,
): Run {
  if (!RUNTIME_TYPES.includes(input.runtimeType)) throw new Error(`Unsupported runtime type: ${input.runtimeType}`);
  if (!database.tasks.some((task) => task.id === input.taskId)) {
    throw new Error(`Task not found: ${input.taskId}`);
  }
  const task = database.tasks.find((candidate) => candidate.id === input.taskId);
  if (task && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(normalizeTaskStatus(task.status))) {
    throw new OperationalConflictError(
      'TASK_TRANSITION_INVALID',
      'A terminal Task cannot receive a new Run. Create or reopen a Task instead.',
      { taskId: task.id, status: normalizeTaskStatus(task.status) },
    );
  }
  const workspaceId = input.workspaceId ?? task?.workspaceId;
  if (!workspaceId) throw new Error(`Workspace context missing for task: ${input.taskId}`);
  if (task && workspaceId !== task.workspaceId) throw new Error('Run workspace does not match its task workspace.');
  assertRuntimeReference(database, input.runtimeId);
  assertModelBindingReference(database, input.modelBindingId);
  if (database.runs.some((run) => run.taskId === input.taskId && isActiveRunStatus(run.status))) {
    throw new OperationalConflictError(
      'RUN_ACTIVE_CONFLICT',
      'A Task may have at most one active Run.',
      { taskId: input.taskId },
    );
  }

  const run: Run = {
    id,
    taskId: input.taskId,
    workspaceId,
    runtimeId: input.runtimeId,
    modelBindingId: input.modelBindingId ?? null,
    status: 'CREATED',
    runtimeType: input.runtimeType,
    nativeRuntimeId: input.nativeRuntimeId,
    nativeSessionId: input.nativeSessionId,
    nativeThreadId: input.nativeThreadId,
    createdAt: timestamp,
    updatedAt: timestamp,
    startedAt: null,
    endedAt: null,
    resultSummary: null,
    metadata: input.metadata ?? {},
  };
  database.runs.push(run);
  database.runMetadata ??= {};
  database.runMetadata[run.id] = { ...run.metadata };
  return run;
}

export function updateRunRecord(
  database: CoreDatabaseDocument,
  id: string,
  input: RunUpdateInput,
  timestamp: string,
): RecordMutationResult<Run> {
  const run = database.runs.find((candidate) => candidate.id === id);
  if (!run) throw new Error(`Run not found: ${id}`);
  let changed = false;
  let statusOutcome: 'APPLIED' | 'NO_OP' = 'NO_OP';
  if (input.status !== undefined) {
    if (!RUN_STATUSES.includes(input.status)) throw new Error(`Unsupported run status: ${input.status}`);
    const evaluated = evaluateRunTransition(run, input.status);
    if (evaluated === 'REJECTED') throw new Error('Rejected Run transitions must provide an operational conflict.');
    statusOutcome = evaluated;
    if (statusOutcome === 'APPLIED') {
      const nextStatus = normalizeRunStatus(input.status);
      run.status = nextStatus;
      changed = true;
      if (isActiveRunStatus(nextStatus) && nextStatus !== 'CREATED' && !run.startedAt) run.startedAt = timestamp;
      if (isTerminalRunStatus(nextStatus) && !run.endedAt) run.endedAt = timestamp;
    }
  }
  if (input.resultSummary !== undefined && run.resultSummary !== input.resultSummary) {
    run.resultSummary = input.resultSummary;
    changed = true;
  }
  if (input.error !== undefined) {
    if (input.error === null && run.error !== undefined) {
      delete run.error;
      changed = true;
    } else if (input.error !== null && run.error !== input.error) {
      run.error = input.error;
      changed = true;
    }
  }
  if (input.nativeRuntimeId !== undefined && run.nativeRuntimeId !== input.nativeRuntimeId) {
    run.nativeRuntimeId = input.nativeRuntimeId;
    changed = true;
  }
  if (input.nativeSessionId !== undefined && run.nativeSessionId !== input.nativeSessionId) {
    run.nativeSessionId = input.nativeSessionId;
    changed = true;
  }
  if (input.nativeThreadId !== undefined && run.nativeThreadId !== input.nativeThreadId) {
    run.nativeThreadId = input.nativeThreadId;
    changed = true;
  }
  if (input.metadata !== undefined && !sameMetadata(run.metadata, input.metadata)) {
    run.metadata = input.metadata;
    changed = true;
  }
  if (changed) {
    run.updatedAt = timestamp;
    database.runMetadata ??= {};
    database.runMetadata[run.id] = { ...run.metadata };
  }
  return { entity: run, outcome: changed ? 'APPLIED' : statusOutcome };
}

export function appendEventRecord(
  database: CoreDatabaseDocument,
  input: CoreEventInput,
  id: string,
  timestamp: string,
): EventAppendResult {
  if (input.idempotencyKey) {
    const existing = database.events.find((event) => event.idempotencyKey === input.idempotencyKey);
    if (existing) return { event: existing, created: false };
  }
  const event: CoreEvent = {
    id,
    source: input.source,
    type: input.type,
    entityId: input.entityId ?? null,
    timestamp,
    payload: redactExternalValue(input.payload) as Record<string, unknown>,
    severity: input.severity ?? 'INFO',
    nativeId: input.nativeId,
    idempotencyKey: input.idempotencyKey,
  };
  database.events.push(event);
  if (database.events.length > CORE_EVENT_LIMIT) {
    database.events.splice(0, database.events.length - CORE_EVENT_LIMIT);
  }
  return { event, created: true };
}

/** Compatibility helper for callers that only need the persisted event value. */
export function createEventRecord(
  database: CoreDatabaseDocument,
  input: CoreEventInput,
  id: string,
  timestamp: string,
): CoreEvent {
  return appendEventRecord(database, input, id, timestamp).event;
}

export function getOverview(database: CoreDatabaseDocument): CoreOverview {
  const activeTaskStatuses = new Set(['READY', 'RUNNING', 'WAITING']);
  return {
    workspaceCount: database.workspaces.length,
    activeRunCount: database.runs.filter((run) => isActiveRunStatus(run.status)).length,
    activeTaskCount: database.tasks.filter((task) => activeTaskStatuses.has(normalizeTaskStatus(task.status))).length,
    runningTaskCount: database.tasks.filter((task) => normalizeTaskStatus(task.status) === 'RUNNING').length,
    recentRunCount: database.runs.length,
    completedTaskCount: database.tasks.filter((task) => normalizeTaskStatus(task.status) === 'COMPLETED').length,
    latestEvent: database.events.length > 0 ? database.events[database.events.length - 1] : null,
    recentEvents: database.events.slice(-10).reverse(),
  };
}
