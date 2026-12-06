export type CoreMetadata = Record<string, string | number | boolean | null>;

export interface Workspace {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  updatedAt: string;
  metadata: CoreMetadata;
  runtimeId?: string | null;
  modelEndpointId?: string | null;
}

/** `PENDING` is a legacy input alias for canonical `READY`. New records never persist it. */
export type TaskStatus = 'DRAFT' | 'READY' | 'PENDING' | 'RUNNING' | 'WAITING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type TaskPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export interface Task {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  policy: CoreMetadata;
  metadata: CoreMetadata;
  runtimeId?: string | null;
  modelBindingId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `COMPLETED` is a legacy input alias for canonical `SUCCEEDED`. New records never persist it. */
export type RunStatus = 'CREATED' | 'PREPARING' | 'RUNNING' | 'WAITING_APPROVAL' | 'SUCCEEDED' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';
export type RuntimeType = 'dsh' | 'codex' | 'future';

export interface Run {
  id: string;
  taskId: string;
  workspaceId: string;
  runtimeId?: string;
  modelBindingId?: string | null;
  status: RunStatus;
  runtimeType: RuntimeType;
  nativeRuntimeId?: string;
  nativeSessionId?: string;
  nativeThreadId?: string;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  resultSummary: string | null;
  metadata: CoreMetadata;
  error?: string;
}

export type CoreEventSource = 'rookiedsh' | 'runtime' | 'adapter' | 'platform';
export type EventSeverity = 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR';

export interface CoreEvent {
  id: string;
  source: CoreEventSource;
  type: string;
  entityId: string | null;
  timestamp: string;
  payload: Record<string, unknown>;
  severity: EventSeverity;
  nativeId?: string;
  /** Stable caller-supplied correlation key used to suppress replayed native callbacks. */
  idempotencyKey?: string;
}

export interface CoreOverview {
  workspaceCount: number;
  activeRunCount: number;
  activeTaskCount: number;
  runningTaskCount: number;
  recentRunCount: number;
  completedTaskCount: number;
  latestEvent: CoreEvent | null;
  recentEvents: CoreEvent[];
}

export interface WorkspaceCreateInput {
  name: string;
  path: string;
  metadata?: CoreMetadata;
}

export interface WorkspaceUpdateInput {
  name?: string;
  path?: string;
  metadata?: CoreMetadata;
}

export interface WorkspaceBindingInput {
  runtimeId?: string | null;
  modelEndpointId?: string | null;
}

export interface TaskCreateInput {
  workspaceId: string;
  title: string;
  description?: string;
  priority?: TaskPriority;
  policy?: CoreMetadata;
  metadata?: CoreMetadata;
  runtimeId?: string | null;
  modelBindingId?: string | null;
}

export interface TaskUpdateInput {
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  policy?: CoreMetadata;
  metadata?: CoreMetadata;
  runtimeId?: string | null;
  modelBindingId?: string | null;
}

export interface RunCreateInput {
  taskId: string;
  workspaceId?: string;
  runtimeId?: string;
  modelBindingId?: string | null;
  runtimeType: RuntimeType;
  nativeRuntimeId?: string;
  nativeSessionId?: string;
  nativeThreadId?: string;
  metadata?: CoreMetadata;
}

export interface RunUpdateInput {
  status?: RunStatus;
  resultSummary?: string | null;
  error?: string | null;
  nativeRuntimeId?: string;
  nativeSessionId?: string;
  nativeThreadId?: string;
  metadata?: CoreMetadata;
}

export interface TaskStatusUpdateInput {
  status: TaskStatus;
}

export interface CoreEventInput {
  source: CoreEventSource;
  type: string;
  entityId?: string | null;
  payload: Record<string, unknown>;
  severity?: EventSeverity;
  nativeId?: string;
  idempotencyKey?: string;
}

export type TransitionOutcome = 'APPLIED' | 'NO_OP' | 'REJECTED';

export type OperationConflictCode =
  | 'TASK_TRANSITION_INVALID'
  | 'RUN_TRANSITION_INVALID'
  | 'TASK_ACTIVE_RUN_REQUIRED'
  | 'TASK_ACTIVE_RUN_CONFLICT'
  | 'RUN_ACTIVE_CONFLICT'
  | 'REFERENCE_NOT_FOUND'
  | 'WORKSPACE_DELETE_CONFLICT'
  | 'MODEL_ENDPOINT_DELETE_CONFLICT';

export interface OperationConflict {
  code: OperationConflictCode;
  message: string;
  details: Record<string, string | number | boolean | null>;
}

export interface TransitionResult<T> {
  outcome: TransitionOutcome;
  entity: T | null;
  conflict: OperationConflict | null;
}

export interface DeleteResult {
  outcome: 'DELETED' | 'NO_OP' | 'REJECTED';
  conflict: OperationConflict | null;
}

export interface RunContextPreflight {
  ok: boolean;
  taskId: string | null;
  runId: string | null;
  workspaceId: string | null;
  runtimeId: string | null;
  modelBindingId: string | null;
  conflict: OperationConflict | null;
}
