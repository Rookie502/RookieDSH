import type { OperationConflict, RunContextPreflight } from '@shared/coreTypes';
import type { CoreDatabaseDocument } from '../../core/types/coreTypes';
import { hasActiveRun, normalizeTaskStatus } from '../../core/operations/lifecyclePolicy';

function rejected(
  code: OperationConflict['code'],
  message: string,
  details: OperationConflict['details'],
): RunContextPreflight {
  return { ok: false, taskId: null, runId: null, workspaceId: null, runtimeId: null, modelBindingId: null, conflict: { code, message, details } };
}

/**
 * Read-only static gate for the future Runtime Executor. It validates only
 * canonical local state; network/model/runtime health remains a dispatch-time concern.
 */
export function validateRunContext(
  database: CoreDatabaseDocument,
  input: { taskId?: string; runId?: string },
): RunContextPreflight {
  const run = input.runId ? database.runs.find((candidate) => candidate.id === input.runId) : null;
  if (input.runId && !run) return rejected('REFERENCE_NOT_FOUND', `Run not found: ${input.runId}`, { reference: 'runId', value: input.runId });
  const taskId = run?.taskId ?? input.taskId ?? null;
  if (!taskId) return rejected('REFERENCE_NOT_FOUND', 'A Task or Run reference is required.', { reference: 'taskId', value: null });
  const task = database.tasks.find((candidate) => candidate.id === taskId);
  if (!task) return rejected('REFERENCE_NOT_FOUND', `Task not found: ${taskId}`, { reference: 'taskId', value: taskId });
  const workspace = database.workspaces.find((candidate) => candidate.id === task.workspaceId);
  if (!workspace) return rejected('REFERENCE_NOT_FOUND', `Workspace not found: ${task.workspaceId}`, { reference: 'workspaceId', value: task.workspaceId });
  const taskStatus = normalizeTaskStatus(task.status);
  if (!['READY', 'RUNNING', 'WAITING'].includes(taskStatus)) {
    return rejected('TASK_TRANSITION_INVALID', `Task ${task.id} is not in an executable state.`, { taskId: task.id, status: taskStatus });
  }
  if (!run && hasActiveRun(database.runs, task.id)) {
    return rejected('RUN_ACTIVE_CONFLICT', 'A Task already has an active Run.', { taskId: task.id });
  }
  const runtimeId = run?.runtimeId ?? task.runtimeId ?? workspace.runtimeId ?? null;
  if (!runtimeId || !database.runtimeInstances.some((runtime) => runtime.id === runtimeId)) {
    return rejected('REFERENCE_NOT_FOUND', 'A valid Runtime binding is required.', { taskId: task.id, runtimeId });
  }
  const modelBindingId = run?.modelBindingId ?? task.modelBindingId ?? null;
  if (modelBindingId && !database.runtimeModelBindings.some((binding) => binding.id === modelBindingId)) {
    return rejected('REFERENCE_NOT_FOUND', `Runtime model binding not found: ${modelBindingId}`, { reference: 'modelBindingId', value: modelBindingId });
  }
  return {
    ok: true,
    taskId: task.id,
    runId: run?.id ?? null,
    workspaceId: workspace.id,
    runtimeId,
    modelBindingId,
    conflict: null,
  };
}
