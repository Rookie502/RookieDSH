import type { PlatformBinding, PlatformBindingInput, PlatformOverview, PlatformResource, PlatformWorkspaceCreateInput, PlatformWorkspaceUpdateInput, PlatformWorkspaceView } from '@shared/platformTypes';
import type { Run, RunCreateInput, RunUpdateInput, Task, TaskCreateInput, TaskUpdateInput } from '@shared/coreTypes';
import { getCoreSnapshot } from '../../core/store/coreStore';
import { getUpdateStatus } from '../../updates/updateManager';
import { listPlatformBindings, createPlatformBinding, removePlatformBinding } from '../binding/bindingService';
import { listPlatformEvents } from '../events/eventBus';
import { listPlatformModels } from '../models/modelService';
import { listPlatformResources } from '../resources/resourceService';
import { createPlatformRun, getPlatformRun, listPlatformRuns, updatePlatformRun } from '../runs/runService';
import { listPlatformRuntimes } from '../runtime/runtimeService';
import { createPlatformTask, getPlatformTask, listPlatformTasks, updatePlatformTask } from '../tasks/taskService';
import { bindPlatformWorkspace, bindPlatformWorkspaceCore, createPlatformWorkspace, deletePlatformWorkspaceMetadata, listPlatformWorkspaces, updatePlatformWorkspace } from '../workspace/workspaceService';
import { validateRunContext } from '../operations/runPreflight';

export function platformResourcesList(): PlatformResource[] {
  return listPlatformResources();
}

export function platformRuntimeList(): PlatformResource[] {
  return listPlatformRuntimes();
}

export function platformModelsList(): PlatformResource[] {
  return listPlatformModels();
}

export function platformWorkspaceList(): PlatformWorkspaceView[] {
  return listPlatformWorkspaces();
}

export function platformWorkspaceCreate(input: PlatformWorkspaceCreateInput): PlatformWorkspaceView {
  return createPlatformWorkspace(input);
}

export function platformWorkspaceUpdate(id: string, input: PlatformWorkspaceUpdateInput): PlatformWorkspaceView {
  return updatePlatformWorkspace(id, input);
}

export function platformWorkspaceDelete(id: string): import('@shared/coreTypes').DeleteResult {
  return deletePlatformWorkspaceMetadata(id);
}

export function platformWorkspaceBind(id: string, input: PlatformBindingInput): PlatformWorkspaceView {
  return bindPlatformWorkspace(id, input);
}

export function platformWorkspaceBindCore(id: string, input: import('@shared/coreTypes').WorkspaceBindingInput): PlatformWorkspaceView {
  return bindPlatformWorkspaceCore(id, input);
}

export function platformTaskList(workspaceId?: string): Task[] {
  return listPlatformTasks(workspaceId);
}

export function platformTaskCreate(input: TaskCreateInput): Task {
  return createPlatformTask(input);
}

export function platformTaskGet(id: string): Task | null {
  return getPlatformTask(id);
}

export function platformTaskUpdate(id: string, input: TaskUpdateInput): Task {
  return updatePlatformTask(id, input);
}

export function platformRunList(taskId?: string, workspaceId?: string): Run[] {
  return listPlatformRuns(taskId, workspaceId);
}

export function platformRunCreate(input: RunCreateInput): Run {
  return createPlatformRun(input);
}

export function platformRunGet(id: string): Run | null {
  return getPlatformRun(id);
}

export function platformRunUpdate(id: string, input: RunUpdateInput): Run {
  return updatePlatformRun(id, input);
}

/** Read-only static execution preflight for the next Runtime Executor phase. */
export function platformRunPreflight(input: { taskId?: string; runId?: string }) {
  return validateRunContext(getCoreSnapshot(), input);
}

export function platformEventList(limit?: number) {
  return listPlatformEvents(limit);
}

export function platformBindingsList(): PlatformBinding[] {
  return listPlatformBindings();
}

export function platformBindingCreate(input: PlatformBindingInput): PlatformBinding {
  return createPlatformBinding(input);
}

export function platformBindingRemove(id: string): boolean {
  return removePlatformBinding(id);
}

export function platformOverview(): PlatformOverview {
  const resources = listPlatformResources();
  const bindings = listPlatformBindings();
  const counts: PlatformOverview['resourceCounts'] = {
    RUNTIME: 0,
    MODEL_ENDPOINT: 0,
    MODEL: 0,
    WORKSPACE: 0,
    HUMAN: 0,
    SERVICE: 0,
  };
  for (const resource of resources) counts[resource.type] += 1;
  const runtime = resources.find((resource) => resource.type === 'RUNTIME');
  const modelStatuses = resources.filter((resource) => resource.type === 'MODEL_ENDPOINT').map((resource) => resource.status);
  const updateAvailable = getUpdateStatus().software.some((version) => version.compatibility === 'update-available');
  const database = getCoreSnapshot();
  const activeTaskStatuses = new Set(['READY', 'RUNNING', 'WAITING']);
  return {
    resourceCounts: counts,
    bindingCount: bindings.length,
    health: {
      runtime: runtime?.status ?? 'UNKNOWN',
      models: modelStatuses.includes('ONLINE') ? 'ONLINE' : modelStatuses.includes('STALE') ? 'STALE' : modelStatuses.includes('OFFLINE') ? 'OFFLINE' : 'UNKNOWN',
      updates: updateAvailable ? 'AVAILABLE' : 'CURRENT',
    },
    operations: {
      activeTasks: database.tasks.filter((task) => activeTaskStatuses.has(task.status)).length,
      runningTasks: database.tasks.filter((task) => task.status === 'RUNNING').length,
      recentRuns: database.runs.length,
    },
    recentEvents: listPlatformEvents(10),
  };
}
