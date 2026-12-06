import type {
  OperationConflict,
  OperationConflictCode,
  Run,
  RunStatus,
  Task,
  TaskStatus,
  TransitionOutcome,
} from '@shared/coreTypes';

/** Canonical operational lifecycle rules. Legacy aliases are accepted only at the boundary. */
export const TASK_TERMINAL_STATUSES = new Set<TaskStatus>(['COMPLETED', 'FAILED', 'CANCELLED']);
export const RUN_TERMINAL_STATUSES = new Set<RunStatus>(['SUCCEEDED', 'FAILED', 'CANCELLED']);
export const ACTIVE_RUN_STATUSES = new Set<RunStatus>(['CREATED', 'PREPARING', 'RUNNING', 'WAITING_APPROVAL', 'UNKNOWN']);
const EXECUTION_ACTIVE_RUN_STATUSES = new Set<RunStatus>(['PREPARING', 'RUNNING', 'WAITING_APPROVAL', 'UNKNOWN']);

const TASK_TRANSITIONS: Readonly<Record<Exclude<TaskStatus, 'PENDING'>, readonly Exclude<TaskStatus, 'PENDING'>[]>> = {
  DRAFT: ['READY', 'CANCELLED'],
  READY: ['RUNNING', 'FAILED', 'CANCELLED'],
  RUNNING: ['WAITING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  WAITING: ['RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
};

const RUN_TRANSITIONS: Readonly<Record<Exclude<RunStatus, 'COMPLETED'>, readonly Exclude<RunStatus, 'COMPLETED'>[]>> = {
  CREATED: ['PREPARING', 'RUNNING', 'CANCELLED', 'UNKNOWN'],
  PREPARING: ['RUNNING', 'WAITING_APPROVAL', 'FAILED', 'CANCELLED', 'UNKNOWN'],
  RUNNING: ['WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'],
  WAITING_APPROVAL: ['PREPARING', 'RUNNING', 'FAILED', 'CANCELLED', 'UNKNOWN'],
  UNKNOWN: ['PREPARING', 'RUNNING', 'FAILED', 'CANCELLED'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
};

export class OperationalConflictError extends Error {
  readonly conflict: OperationConflict;

  constructor(code: OperationConflictCode, message: string, details: OperationConflict['details'] = {}) {
    super(message);
    this.name = 'OperationalConflictError';
    this.conflict = { code, message, details };
  }
}

export function normalizeTaskStatus(status: TaskStatus): Exclude<TaskStatus, 'PENDING'> {
  return status === 'PENDING' ? 'READY' : status;
}

export function normalizeRunStatus(status: RunStatus): Exclude<RunStatus, 'COMPLETED'> {
  return status === 'COMPLETED' ? 'SUCCEEDED' : status;
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TASK_TERMINAL_STATUSES.has(normalizeTaskStatus(status));
}

export function isTerminalRunStatus(status: RunStatus): boolean {
  return RUN_TERMINAL_STATUSES.has(normalizeRunStatus(status));
}

export function isActiveRunStatus(status: RunStatus): boolean {
  return ACTIVE_RUN_STATUSES.has(normalizeRunStatus(status));
}

export function hasExecutionActiveRun(runs: Run[], taskId: string): boolean {
  return runs.some((run) => run.taskId === taskId && EXECUTION_ACTIVE_RUN_STATUSES.has(normalizeRunStatus(run.status)));
}

export function hasActiveRun(runs: Run[], taskId: string): boolean {
  return runs.some((run) => run.taskId === taskId && isActiveRunStatus(run.status));
}

export function evaluateTaskTransition(
  task: Task,
  requestedStatus: TaskStatus,
  runs: Run[],
): TransitionOutcome {
  const current = normalizeTaskStatus(task.status);
  const next = normalizeTaskStatus(requestedStatus);
  if (current === next) return 'NO_OP';
  if (!TASK_TRANSITIONS[current].includes(next)) {
    throw new OperationalConflictError(
      'TASK_TRANSITION_INVALID',
      `Task transition ${current} → ${next} is not allowed.`,
      { taskId: task.id, from: current, to: next },
    );
  }
  if (next === 'RUNNING' && !hasExecutionActiveRun(runs, task.id)) {
    throw new OperationalConflictError(
      'TASK_ACTIVE_RUN_REQUIRED',
      'A Task can enter RUNNING only when it has an active Run.',
      { taskId: task.id, requestedStatus: next },
    );
  }
  if (isTerminalTaskStatus(next) && hasActiveRun(runs, task.id)) {
    throw new OperationalConflictError(
      'TASK_ACTIVE_RUN_CONFLICT',
      'A Task cannot become terminal while an active Run still exists.',
      { taskId: task.id, requestedStatus: next },
    );
  }
  return 'APPLIED';
}

export function evaluateRunTransition(run: Run, requestedStatus: RunStatus): TransitionOutcome {
  const current = normalizeRunStatus(run.status);
  const next = normalizeRunStatus(requestedStatus);
  if (current === next) return 'NO_OP';
  if (!RUN_TRANSITIONS[current].includes(next)) {
    throw new OperationalConflictError(
      'RUN_TRANSITION_INVALID',
      `Run transition ${current} → ${next} is not allowed.`,
      { runId: run.id, from: current, to: next },
    );
  }
  return 'APPLIED';
}

export function conflict(code: OperationConflictCode, message: string, details: OperationConflict['details'] = {}): OperationConflict {
  return { code, message, details };
}
