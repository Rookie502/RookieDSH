import type { Run, RunCreateInput, RunStatus, RunUpdateInput } from '@shared/coreTypes';
import { createRunRecord, updateRunRecord } from '../../core/store/coreOperations';
import { getCoreSnapshot } from '../../core/store/coreStore';
import { randomUUID } from 'node:crypto';
import { commitPlatformMutation } from '../events/eventBus';

export function listPlatformRuns(taskId?: string, workspaceId?: string): Run[] {
  return getCoreSnapshot().runs.filter((run) => (!taskId || run.taskId === taskId) && (!workspaceId || run.workspaceId === workspaceId));
}

export function getPlatformRun(id: string): Run | null {
  return getCoreSnapshot().runs.find((run) => run.id === id) ?? null;
}

export function createPlatformRun(input: RunCreateInput): Run {
  return commitPlatformMutation((database, context) => {
    const run = createRunRecord(database, input, randomUUID(), context.timestamp);
    context.appendEvent({
      source: 'platform',
      type: 'run.created',
      entityId: run.id,
      payload: { taskId: run.taskId, workspaceId: run.workspaceId, runtimeId: run.runtimeId ?? null },
      severity: 'INFO',
      idempotencyKey: `run.created:${run.id}`,
    });
    return run;
  }).value;
}

export function updatePlatformRun(id: string, input: RunUpdateInput): Run {
  return commitPlatformMutation((database, context) => {
    const previous = database.runs.find((run) => run.id === id);
    const result = updateRunRecord(database, id, input, context.timestamp);
    if (result.outcome === 'NO_OP') return result.entity;
    const updated = result.entity;
    context.appendEvent({
      source: 'platform',
      type: input.status && input.status !== previous?.status ? 'run.statusChanged' : 'run.updated',
      entityId: updated.id,
      payload: { taskId: updated.taskId, workspaceId: updated.workspaceId, status: updated.status, previousStatus: previous?.status ?? null },
      severity: runStatusSeverity(updated.status),
    });
    return updated;
  }).value;
}

function runStatusSeverity(status: RunStatus): 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR' {
  if (status === 'SUCCEEDED' || status === 'COMPLETED') return 'SUCCESS';
  if (status === 'FAILED') return 'ERROR';
  if (status === 'WAITING_APPROVAL' || status === 'UNKNOWN') return 'WARNING';
  return 'INFO';
}
