import { randomUUID } from 'node:crypto';
import type { Run, RunStatus, Task } from '@shared/coreTypes';
import type {
  CommandReceipt,
  ExecutionCapabilitySnapshot,
  ExecutionPreflightResult,
  ExecutionRequest,
  ExecutionStartResult,
  NativeExecutionEvent,
  RuntimeSessionRef,
} from '@shared/runtimeExecutionTypes';
import { getCoreSnapshot } from '../../core/store/coreStore';
import { isTerminalRunStatus } from '../../core/operations/lifecyclePolicy';
import { emitPlatformEvent } from '../../platform/events/eventBus';
import { createPlatformRun, getPlatformRun, updatePlatformRun } from '../../platform/runs/runService';
import { platformRunPreflight } from '../../platform/services/platformService';
import { getPlatformTask, updatePlatformTask } from '../../platform/tasks/taskService';
import { redactExternalError, redactExternalValue } from '../../security/externalTextRedaction';
import type { RuntimeOperationCoordinator } from '../RuntimeOperationCoordinator';
import type { RuntimeAdapter } from '../adapters/RuntimeAdapter';
import type { RuntimeExecutionPort } from './RuntimeExecutionPort';

const CODEX_RUNTIME_ID = 'codex';

function capabilityFailure(capability: ExecutionCapabilitySnapshot | null, reason: string): ExecutionPreflightResult {
  return { ok: false, taskId: null, workspaceId: null, runtimeId: null, modelBindingId: null, capability, reason };
}

function sessionFromRun(run: Run): RuntimeSessionRef {
  const nativeRunId = typeof run.metadata.nativeRunId === 'string' ? run.metadata.nativeRunId : undefined;
  return {
    runtimeId: run.runtimeId ?? CODEX_RUNTIME_ID,
    adapterKind: typeof run.metadata.adapterKind === 'string' ? run.metadata.adapterKind : 'codex-app-server',
    nativeSessionId: run.nativeSessionId,
    nativeThreadId: run.nativeThreadId,
    nativeRunId,
    adoptedAt: run.updatedAt,
    provenance: run.nativeThreadId ? 'adopted' : 'unknown',
  };
}

function terminalRunStatus(eventType: string): RunStatus | null {
  if (eventType === 'execution.succeeded') return 'SUCCEEDED';
  if (eventType === 'execution.failed') return 'FAILED';
  if (eventType === 'execution.cancelled') return 'CANCELLED';
  if (eventType === 'approval.requested') return 'WAITING_APPROVAL';
  if (eventType === 'execution.started') return 'RUNNING';
  if (eventType === 'projection.degraded') return 'UNKNOWN';
  return null;
}

function taskStatusForRun(status: RunStatus): 'RUNNING' | 'WAITING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | null {
  if (status === 'RUNNING') return 'RUNNING';
  if (status === 'WAITING_APPROVAL') return 'WAITING';
  if (status === 'SUCCEEDED') return 'COMPLETED';
  if (status === 'FAILED') return 'FAILED';
  if (status === 'CANCELLED') return 'CANCELLED';
  return null;
}

function safeSummary(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return redactExternalError(String(value)).slice(0, 4_000) || null;
}

export class ExecutionService {
  private readonly observations = new Map<string, Promise<void>>();

  constructor(
    private readonly adapters: ReadonlyMap<string, RuntimeAdapter>,
    private readonly coordinator: RuntimeOperationCoordinator,
  ) {}

  async preflight(taskId: string): Promise<ExecutionPreflightResult> {
    const staticPreflight = platformRunPreflight({ taskId });
    if (!staticPreflight.ok || !staticPreflight.runtimeId) {
      return {
        ok: false,
        taskId: staticPreflight.taskId,
        workspaceId: staticPreflight.workspaceId,
        runtimeId: staticPreflight.runtimeId,
        modelBindingId: staticPreflight.modelBindingId,
        capability: null,
        reason: staticPreflight.conflict?.message ?? 'Execution preflight failed.',
      };
    }
    const adapter = this.adapters.get(staticPreflight.runtimeId);
    const port = adapter?.getExecutionPort?.() ?? null;
    if (!port) return capabilityFailure(null, `Runtime ${staticPreflight.runtimeId} has no confirmed structured execution port.`);
    let capability: ExecutionCapabilitySnapshot;
    try {
      capability = await port.capabilities();
    } catch (error) {
      return {
        ok: false,
        taskId: staticPreflight.taskId,
        workspaceId: staticPreflight.workspaceId,
        runtimeId: staticPreflight.runtimeId,
        modelBindingId: staticPreflight.modelBindingId,
        capability: null,
        reason: redactExternalError(error),
      };
    }
    const supported = capability.createSession === 'SUPPORTED' && capability.submitInput === 'SUPPORTED';
    return {
      ok: supported,
      taskId: staticPreflight.taskId,
      workspaceId: staticPreflight.workspaceId,
      runtimeId: staticPreflight.runtimeId,
      modelBindingId: staticPreflight.modelBindingId,
      capability,
      reason: supported ? null : capability.compatibilityWarning ?? 'Runtime does not support structured task execution.',
    };
  }

  async startRun(taskId: string): Promise<ExecutionStartResult> {
    return this.coordinator.run('EXECUTION_DISPATCH', async () => {
      const preflight = await this.preflight(taskId);
      if (!preflight.ok || !preflight.runtimeId || !preflight.workspaceId) {
        throw new Error(preflight.reason ?? 'Execution preflight failed.');
      }
      const task = getPlatformTask(taskId);
      if (!task) throw new Error(`Task not found: ${taskId}`);
      const workspace = getCoreSnapshot().workspaces.find((candidate) => candidate.id === preflight.workspaceId);
      if (!workspace) throw new Error(`Workspace not found: ${preflight.workspaceId}`);
      const adapter = this.adapters.get(preflight.runtimeId);
      const port = adapter?.getExecutionPort?.() ?? null;
      if (!port) throw new Error(`Runtime ${preflight.runtimeId} has no execution port.`);

      const dispatchKey = `rookiedsh:${task.id}:${randomUUID()}`;
      let run = createPlatformRun({
        taskId: task.id,
        workspaceId: workspace.id,
        runtimeId: preflight.runtimeId,
        modelBindingId: preflight.modelBindingId,
        runtimeType: preflight.runtimeId === CODEX_RUNTIME_ID ? 'codex' : 'future',
        metadata: {
          dispatchKey,
          adapterKind: 'codex-app-server',
          executionPolicy: 'read-only',
        },
      });
      this.record(run.id, 'execution.dispatchPrepared', { dispatchKey, runtimeId: preflight.runtimeId });
      run = updatePlatformRun(run.id, { status: 'PREPARING' });
      // The Task is marked active before the external request. If the request
      // acknowledgement is lost, the durable Run remains the single authority.
      updatePlatformTask(task.id, { status: 'RUNNING' });

      const request: ExecutionRequest = {
        runtimeId: preflight.runtimeId,
        taskId: task.id,
        prompt: task.description.trim() || task.title,
        workspaceId: workspace.id,
        modelBindingId: preflight.modelBindingId ?? undefined,
        metadata: { dispatchKey, workspacePath: workspace.path },
      };
      try {
        const receipt = await port.create(request);
        if (!receipt.accepted || !receipt.session) {
          run = updatePlatformRun(run.id, { status: 'FAILED', error: receipt.error ?? 'Runtime rejected the dispatch.' });
          updatePlatformTask(task.id, { status: 'FAILED' });
          this.record(run.id, 'execution.failed', { error: receipt.error ?? 'Runtime rejected the dispatch.' });
          return { run, dispatchKey, preflight };
        }
        run = updatePlatformRun(run.id, {
          status: 'RUNNING',
          nativeRuntimeId: receipt.session.runtimeId,
          nativeSessionId: receipt.session.nativeSessionId,
          nativeThreadId: receipt.session.nativeThreadId,
          metadata: { ...run.metadata, nativeRunId: receipt.session.nativeRunId ?? null },
        });
        this.record(run.id, 'execution.dispatchAccepted', { dispatchKey, nativeThreadId: receipt.session.nativeThreadId ?? null, nativeRunId: receipt.session.nativeRunId ?? null }, receipt.session.nativeRunId);
        this.record(run.id, 'execution.started', { nativeThreadId: receipt.session.nativeThreadId ?? null, nativeRunId: receipt.session.nativeRunId ?? null }, receipt.session.nativeRunId);
        this.observe(run.id, port, receipt.session);
        return { run, dispatchKey, preflight };
      } catch (error) {
        const uncertain = Boolean((error as { uncertain?: unknown })?.uncertain);
        run = updatePlatformRun(run.id, uncertain
          ? { status: 'UNKNOWN', error: redactExternalError(error) }
          : { status: 'FAILED', error: redactExternalError(error) });
        if (!uncertain) updatePlatformTask(task.id, { status: 'FAILED' });
        this.record(run.id, uncertain ? 'projection.degraded' : 'execution.failed', { error: redactExternalError(error), uncertain });
        return { run, dispatchKey, preflight };
      }
    });
  }

  async cancelRun(runId: string): Promise<CommandReceipt> {
    return this.coordinator.run('EXECUTION_DISPATCH', async () => {
      const run = getPlatformRun(runId);
      if (!run) return { accepted: false, state: 'REJECTED', error: `Run not found: ${runId}` };
      if (isTerminalRunStatus(run.status)) return { accepted: false, state: 'REJECTED', error: `Run ${runId} is already terminal.` };
      const adapter = this.adapters.get(run.runtimeId ?? '');
      const port = adapter?.getExecutionPort?.() ?? null;
      if (!port) return { accepted: false, state: 'UNSUPPORTED', error: 'This Runtime has no structured cancel capability.' };
      const receipt = await port.control(sessionFromRun(run), { type: 'CANCEL', reason: 'Cancelled by user.' });
      if (receipt.accepted) {
        const updated = updatePlatformRun(run.id, { status: 'CANCELLED' });
        updatePlatformTask(updated.taskId, { status: 'CANCELLED' });
        this.record(updated.id, 'execution.cancelled', { reason: 'Cancelled by user.' });
      }
      return receipt;
    });
  }

  async reconcileNonTerminalRuns(): Promise<void> {
    const runs = getCoreSnapshot().runs.filter((run) => run.runtimeId === CODEX_RUNTIME_ID && !isTerminalRunStatus(run.status));
    for (const run of runs) {
      const adapter = this.adapters.get(CODEX_RUNTIME_ID);
      const port = adapter?.getExecutionPort?.() ?? null;
      if (!port || !run.nativeThreadId) {
        updatePlatformRun(run.id, { status: 'UNKNOWN', error: 'Codex execution cannot be reconciled without a native thread reference.' });
        this.record(run.id, 'projection.degraded', { reason: 'native-reference-missing' });
        continue;
      }
      const snapshot = await port.query(sessionFromRun(run));
      if (snapshot.state === 'SUCCEEDED' || snapshot.state === 'FAILED' || snapshot.state === 'CANCELLED') {
        await this.applyEvent(run.id, {
          sequence: `reconcile:${run.id}:${snapshot.state}`,
          timestamp: snapshot.observedAt,
          type: snapshot.state === 'SUCCEEDED' ? 'execution.succeeded' : snapshot.state === 'FAILED' ? 'execution.failed' : 'execution.cancelled',
          session: snapshot.session,
          payload: { resultSummary: snapshot.resultSummary ?? null, error: snapshot.error ?? null },
        });
      } else {
        updatePlatformRun(run.id, { status: snapshot.state === 'RUNNING' ? 'RUNNING' : 'UNKNOWN', error: snapshot.error ?? null });
        this.record(run.id, 'projection.degraded', { reason: snapshot.error ?? 'Codex native state is not currently determinable.' });
      }
    }
  }

  async shutdown(): Promise<void> {
    for (const adapter of this.adapters.values()) await adapter.stop();
  }

  private observe(runId: string, port: RuntimeExecutionPort, session: RuntimeSessionRef): void {
    if (this.observations.has(runId)) return;
    const observation = (async () => {
      try {
        for await (const event of port.subscribe(session)) {
          await this.applyEvent(runId, event);
          if (event.type === 'execution.succeeded' || event.type === 'execution.failed' || event.type === 'execution.cancelled') break;
        }
      } catch (error) {
        const run = getPlatformRun(runId);
        if (run && !isTerminalRunStatus(run.status)) {
          updatePlatformRun(runId, { status: 'UNKNOWN', error: redactExternalError(error) });
          this.record(runId, 'projection.degraded', { error: redactExternalError(error) });
        }
      } finally {
        this.observations.delete(runId);
      }
    })();
    this.observations.set(runId, observation);
  }

  private async applyEvent(runId: string, event: NativeExecutionEvent): Promise<void> {
    const run = getPlatformRun(runId);
    if (!run) return;
    if (event.type === 'message.delta') return;
    this.record(runId, event.type, event.payload, event.sequence);
    const nextStatus = terminalRunStatus(event.type);
    if (!nextStatus || isTerminalRunStatus(run.status)) return;
    const error = safeSummary(event.payload.error);
    const resultSummary = safeSummary(event.payload.resultSummary ?? event.payload.text);
    const updated = updatePlatformRun(runId, {
      status: nextStatus,
      error: error ?? (nextStatus === 'FAILED' ? 'Codex execution failed.' : undefined),
      resultSummary: resultSummary ?? undefined,
    });
    const taskStatus = taskStatusForRun(updated.status);
    if (taskStatus) updatePlatformTask(updated.taskId, { status: taskStatus });
  }

  private record(runId: string, type: string, payload: Record<string, unknown>, nativeId?: string): void {
    const safePayload = redactExternalValue(payload) as Record<string, unknown>;
    const sequence = typeof payload.sequence === 'string' ? payload.sequence : nativeId ?? randomUUID();
    emitPlatformEvent({
      source: 'adapter',
      type,
      entityId: runId,
      payload: safePayload,
      severity: type.includes('failed') || type === 'projection.degraded' ? 'ERROR' : type.includes('succeeded') ? 'SUCCESS' : 'INFO',
      nativeId,
      idempotencyKey: `execution:${runId}:${type}:${sequence}`,
    });
  }
}
