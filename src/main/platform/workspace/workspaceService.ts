import { randomUUID } from 'node:crypto';
import type { DeleteResult, Workspace, WorkspaceBindingInput, WorkspaceUpdateInput } from '@shared/coreTypes';
import type { PlatformBindingInput, PlatformWorkspaceCreateInput, PlatformWorkspaceView } from '@shared/platformTypes';
import {
  bindWorkspaceRecord,
  createWorkspaceRecord,
  deleteWorkspaceRecord,
  updateWorkspaceRecord,
} from '../../core/store/coreOperations';
import { getCoreSnapshot } from '../../core/store/coreStore';
import { listPlatformEvents, commitPlatformMutation } from '../events/eventBus';
import { PLATFORM_POLICY } from '../policy/platformPolicy';

function toView(workspace: Workspace): PlatformWorkspaceView {
  const database = getCoreSnapshot();
  const runtime = workspace.runtimeId ? database.runtimeInstances.find((candidate) => candidate.id === workspace.runtimeId) : null;
  const endpoint = workspace.modelEndpointId ? database.modelEndpoints.find((candidate) => candidate.id === workspace.modelEndpointId) : null;
  const workspaceTasks = database.tasks.filter((task) => task.workspaceId === workspace.id);
  const taskIds = new Set(workspaceTasks.map((task) => task.id));
  const workspaceEvents = listPlatformEvents(50).filter((event) => event.entityId === workspace.id || event.payload.workspaceId === workspace.id);
  const runCount = database.runs.filter((run) => run.workspaceId === workspace.id || taskIds.has(run.taskId)).length;
  return {
    ...workspace,
    runtimeName: runtime?.id === 'deepseek-harness' ? 'DeepSeek Harness' : runtime?.id ?? null,
    modelNames: endpoint?.models ?? [],
    taskCount: workspaceTasks.length,
    activeTaskCount: workspaceTasks.filter((task) => ['READY', 'RUNNING', 'WAITING'].includes(task.status)).length,
    runCount,
    recentEvents: workspaceEvents.slice(0, 10),
    recentRunCount: runCount,
  };
}

export function listPlatformWorkspaces(): PlatformWorkspaceView[] {
  return getCoreSnapshot().workspaces.map(toView);
}

export function createPlatformWorkspace(input: PlatformWorkspaceCreateInput): PlatformWorkspaceView {
  const workspace = commitPlatformMutation((database, context) => {
    const created = createWorkspaceRecord(database, input, randomUUID(), context.timestamp);
    context.appendEvent({
      source: 'platform',
      type: 'workspace.created',
      entityId: created.id,
      payload: { name: created.name, path: created.path },
      severity: 'INFO',
      idempotencyKey: `workspace.created:${created.id}`,
    });
    return created;
  }).value;
  return toView(workspace);
}

export function updatePlatformWorkspace(id: string, input: WorkspaceUpdateInput): PlatformWorkspaceView {
  const workspace = commitPlatformMutation((database, context) => {
    const updated = updateWorkspaceRecord(database, id, input, context.timestamp);
    context.appendEvent({
      source: 'platform',
      type: 'workspace.updated',
      entityId: updated.id,
      payload: { name: updated.name, path: updated.path },
      severity: 'INFO',
    });
    return updated;
  }).value;
  return toView(workspace);
}

/** Removes RookieDSH metadata only after proving no operational history references it. */
export function deletePlatformWorkspaceMetadata(id: string): DeleteResult {
  if (PLATFORM_POLICY.deleteWorkspaceDirectory) throw new Error('Platform policy forbids deleting workspace directories.');
  const snapshot = getCoreSnapshot();
  const workspace = snapshot.workspaces.find((candidate) => candidate.id === id);
  if (!workspace) return { outcome: 'NO_OP', conflict: null };
  const taskCount = snapshot.tasks.filter((task) => task.workspaceId === id).length;
  const runCount = snapshot.runs.filter((run) => run.workspaceId === id).length;
  if (taskCount > 0 || runCount > 0) {
    return {
      outcome: 'REJECTED',
      conflict: {
        code: 'WORKSPACE_DELETE_CONFLICT',
        message: `Workspace cannot be removed while ${taskCount} Task(s) and ${runCount} Run(s) still reference it.`,
        details: { workspaceId: id, taskCount, runCount },
      },
    };
  }
  commitPlatformMutation((database, context) => {
    deleteWorkspaceRecord(database, id);
    // `bindings[]` only retains explicit compatibility metadata; derived edges are rebuilt on read.
    database.bindings = database.bindings.filter((binding) => binding.sourceId !== id);
    context.appendEvent({ source: 'platform', type: 'workspace.deletedMetadata', entityId: id, payload: {}, severity: 'INFO' });
    return true;
  });
  return { outcome: 'DELETED', conflict: null };
}

export function bindPlatformWorkspace(id: string, input: PlatformBindingInput): PlatformWorkspaceView {
  if (input.type !== 'WORKSPACE_RUNTIME' && input.type !== 'WORKSPACE_MODEL') {
    throw new Error('Workspace bindings must target a runtime or model endpoint.');
  }
  const binding: WorkspaceBindingInput = input.type === 'WORKSPACE_RUNTIME'
    ? { runtimeId: input.targetId }
    : { modelEndpointId: input.targetId };
  const workspace = commitPlatformMutation((database, context) => {
    const updated = bindWorkspaceRecord(database, id, binding, context.timestamp);
    context.appendEvent({
      source: 'platform',
      type: 'workspace.bindingChanged',
      entityId: id,
      payload: { bindingType: input.type, targetId: input.targetId },
      severity: 'INFO',
    });
    return updated;
  }).value;
  return toView(workspace);
}

/** Compatibility path for the legacy core IPC shape; it still uses the same atomic Platform owner. */
export function bindPlatformWorkspaceCore(id: string, input: WorkspaceBindingInput): PlatformWorkspaceView {
  const workspace = commitPlatformMutation((database, context) => {
    const updated = bindWorkspaceRecord(database, id, input, context.timestamp);
    context.appendEvent({
      source: 'platform',
      type: 'workspace.bindingChanged',
      entityId: id,
      payload: { bindingType: 'CORE_COMPATIBILITY', runtimeId: input.runtimeId ?? null, modelEndpointId: input.modelEndpointId ?? null },
      severity: 'INFO',
    });
    return updated;
  }).value;
  return toView(workspace);
}
