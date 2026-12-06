import type { Task, TaskCreateInput, TaskStatus, TaskUpdateInput } from '@shared/coreTypes';
import { createTaskRecord, updateTaskRecord } from '../../core/store/coreOperations';
import { getCoreSnapshot } from '../../core/store/coreStore';
import { randomUUID } from 'node:crypto';
import { commitPlatformMutation } from '../events/eventBus';

export function listPlatformTasks(workspaceId?: string): Task[] {
  const tasks = getCoreSnapshot().tasks;
  return workspaceId ? tasks.filter((task) => task.workspaceId === workspaceId) : tasks;
}

export function getPlatformTask(id: string): Task | null {
  return getCoreSnapshot().tasks.find((task) => task.id === id) ?? null;
}

export function createPlatformTask(input: TaskCreateInput): Task {
  return commitPlatformMutation((database, context) => {
    const task = createTaskRecord(database, input, randomUUID(), context.timestamp);
    context.appendEvent({
      source: 'platform',
      type: 'task.created',
      entityId: task.id,
      payload: { workspaceId: task.workspaceId, title: task.title, status: task.status },
      severity: 'INFO',
      idempotencyKey: `task.created:${task.id}`,
    });
    return task;
  }).value;
}

export function updatePlatformTask(id: string, input: TaskUpdateInput): Task {
  return commitPlatformMutation((database, context) => {
    const previous = database.tasks.find((task) => task.id === id);
    const result = updateTaskRecord(database, id, input, context.timestamp);
    if (result.outcome === 'NO_OP') return result.entity;
    const updated = result.entity;
    context.appendEvent({
      source: 'platform',
      type: input.status && input.status !== previous?.status ? 'task.statusChanged' : 'task.updated',
      entityId: updated.id,
      payload: { workspaceId: updated.workspaceId, status: updated.status, previousStatus: previous?.status ?? null },
      severity: taskStatusSeverity(updated.status),
    });
    return updated;
  }).value;
}

function taskStatusSeverity(status: TaskStatus): 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR' {
  if (status === 'COMPLETED') return 'SUCCESS';
  if (status === 'FAILED') return 'ERROR';
  if (status === 'WAITING') return 'WARNING';
  return 'INFO';
}
