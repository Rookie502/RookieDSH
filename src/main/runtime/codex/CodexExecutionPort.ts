import { randomUUID } from 'node:crypto';
import type { DshCapabilitySet } from '@shared/runtimeBindingTypes';
import type { RuntimeInfo } from '@shared/types';
import type {
  CommandReceipt,
  DispatchReceipt,
  ExecutionCapabilitySnapshot,
  ExecutionCommand,
  ExecutionRequest,
  NativeExecutionEvent,
  NativeExecutionSnapshot,
  RuntimeSessionRef,
} from '@shared/runtimeExecutionTypes';
import { redactExternalError, redactExternalText, redactExternalValue } from '../../security/externalTextRedaction';
import { CodexAppServerClient, CodexTransportError, type CodexServerMessage, type JsonRpcServerRequest, resolveCodexInstallation } from './CodexAppServerClient';
import type { RuntimeExecutionPort } from '../execution/RuntimeExecutionPort';

const MAX_EVENT_HISTORY = 200;
const MAX_RESULT_LENGTH = 4_000;
const MAX_PAYLOAD_TEXT = 2_000;

interface SessionChannel {
  session: RuntimeSessionRef;
  history: NativeExecutionEvent[];
  waiters: Array<(event: NativeExecutionEvent | null) => void>;
  closed: boolean;
  latestSummary: string | null;
}

function boundedText(value: unknown, limit = MAX_PAYLOAD_TEXT): string {
  return redactExternalText(String(value ?? '')).slice(0, limit);
}

function sessionFor(threadId: string, turnId: string | undefined): RuntimeSessionRef {
  return {
    runtimeId: 'codex',
    adapterKind: 'codex-app-server',
    nativeSessionId: threadId,
    nativeThreadId: threadId,
    nativeRunId: turnId,
    adoptedAt: new Date().toISOString(),
    provenance: 'created',
  };
}

function eventSequence(method: string, params: Record<string, unknown>): string {
  const threadId = typeof params.threadId === 'string' ? params.threadId : 'unknown-thread';
  const turnId = typeof params.turnId === 'string' ? params.turnId : 'unknown-turn';
  const itemId = typeof params.itemId === 'string'
    ? params.itemId
    : typeof params.item === 'object' && params.item && 'id' in params.item
    ? String((params.item as { id?: unknown }).id ?? '')
    : '';
  return `${threadId}:${turnId}:${itemId}:${method}`;
}

function readStatus(turn: Record<string, unknown> | undefined): NativeExecutionSnapshot['state'] {
  const status = turn?.status;
  if (status === 'inProgress') return 'RUNNING';
  if (status === 'interrupted') return 'CANCELLED';
  if (status === 'failed') return 'FAILED';
  if (status === 'completed') return turn?.error ? 'FAILED' : 'SUCCEEDED';
  return 'UNKNOWN';
}

export class CodexExecutionPort implements RuntimeExecutionPort {
  private readonly client: CodexAppServerClient;
  private readonly channels = new Map<string, SessionChannel>();
  private readonly dispatches = new Map<string, RuntimeSessionRef>();
  private status: RuntimeInfo = {
    status: 'STOPPED',
    readiness: 'NOT_STARTED',
    pid: null,
    url: null,
    error: null,
    startedAt: null,
  };
  private version: string | null = null;
  private capabilitySnapshot: ExecutionCapabilitySnapshot | null = null;

  constructor(private readonly cwd = process.cwd()) {
    this.client = new CodexAppServerClient({
      cwd,
      onMessage: (message) => this.handleMessage(message),
      onServerRequest: (request) => this.handleServerRequest(request),
      onDiagnostic: (message) => {
        this.status = { ...this.status, error: boundedText(message, 1_000) };
      },
      onExit: (error) => {
        if (this.status.status !== 'STOPPING') {
          this.status = { ...this.status, status: 'FAILED', readiness: 'NOT_STARTED', pid: null, error: error ? boundedText(error, 1_000) : 'Codex app-server exited unexpectedly.' };
        }
        for (const channel of this.channels.values()) {
          channel.closed = true;
          for (const waiter of channel.waiters.splice(0)) waiter(null);
        }
      },
    });
  }

  getStatus(): RuntimeInfo {
    return { ...this.status };
  }

  async start(): Promise<void> {
    if (this.status.status === 'RUNNING' && this.client.isRunning()) return;
    this.status = { ...this.status, status: 'STARTING', readiness: 'NOT_STARTED', error: null };
    try {
      await this.client.start();
      const now = new Date().toISOString();
      this.status = {
        status: 'RUNNING',
        readiness: 'PROCESS_RUNNING',
        pid: this.client.pid,
        url: null,
        error: null,
        startedAt: now,
      };
    } catch (error) {
      this.status = { ...this.status, status: 'FAILED', readiness: 'NOT_STARTED', pid: null, error: redactExternalError(error) };
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.status.status === 'STOPPED' && !this.client.isRunning()) return;
    this.status = { ...this.status, status: 'STOPPING' };
    await this.client.stop();
    for (const channel of this.channels.values()) {
      channel.closed = true;
      for (const waiter of channel.waiters.splice(0)) waiter(null);
    }
    this.status = { status: 'STOPPED', readiness: 'NOT_STARTED', pid: null, url: null, error: null, startedAt: null };
  }

  async capabilities(): Promise<ExecutionCapabilitySnapshot> {
    if (!this.capabilitySnapshot) {
      const installation = await resolveCodexInstallation();
      this.version = installation?.version ?? this.version;
      this.capabilitySnapshot = {
        runtimeId: 'codex',
        adapterKind: 'codex-app-server',
        dshVersion: this.version,
        checkedAt: new Date().toISOString(),
        createSession: installation ? 'SUPPORTED' : 'UNSUPPORTED',
        submitInput: installation ? 'SUPPORTED' : 'UNSUPPORTED',
        queryState: installation ? 'SUPPORTED' : 'UNKNOWN',
        subscribeEvents: installation ? 'SUPPORTED' : 'UNKNOWN',
        cancel: installation ? 'SUPPORTED' : 'UNKNOWN',
        resume: 'UNKNOWN',
        permissionInput: 'UNKNOWN',
        source: 'Codex app-server generated protocol + stdio handshake',
        compatibilityWarning: installation ? null : 'Codex CLI was not detected on this machine.',
      };
    }
    return { ...this.capabilitySnapshot };
  }

  async create(request: ExecutionRequest): Promise<DispatchReceipt> {
    const dispatchKey = typeof request.metadata?.dispatchKey === 'string'
      ? request.metadata.dispatchKey
      : randomUUID();
    const existing = this.dispatches.get(dispatchKey);
    if (existing) return { accepted: true, state: 'ACCEPTED', session: existing, error: null };

    await this.start();
    try {
      const workspacePath = typeof request.metadata?.workspacePath === 'string' ? request.metadata.workspacePath : this.cwd;
      const thread = await this.client.request<{ thread?: { id?: string } }>('thread/start', {
        cwd: workspacePath,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        ephemeral: true,
      }, 45_000, false);
      const threadId = thread.thread?.id;
      if (!threadId) throw new CodexTransportError('Codex thread/start returned no thread id.');

      const channel: SessionChannel = {
        session: sessionFor(threadId, undefined),
        history: [],
        waiters: [],
        closed: false,
        latestSummary: null,
      };
      this.channels.set(threadId, channel);
      const turn = await this.client.request<{ turn?: { id?: string } }>('turn/start', {
        threadId,
        input: [{ type: 'text', text: request.prompt }],
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      }, 45_000, true);
      const turnId = turn.turn?.id;
      if (!turnId) {
        this.channels.delete(threadId);
        throw new CodexTransportError('Codex turn/start returned no turn id.');
      }
      channel.session.nativeRunId = turnId;
      const session = channel.session;
      this.dispatches.set(dispatchKey, session);
      return { accepted: true, state: 'ACCEPTED', session, error: null };
    } catch (error) {
      if (error instanceof CodexTransportError && error.uncertain) throw error;
      return {
        accepted: false,
        state: 'REJECTED',
        session: null,
        error: redactExternalError(error),
      };
    }
  }

  async query(session: RuntimeSessionRef): Promise<NativeExecutionSnapshot> {
    if (!session.nativeThreadId) {
      return { session, state: 'UNKNOWN', error: 'Codex session has no native thread id.', observedAt: new Date().toISOString() };
    }
    await this.start();
    try {
      const response = await this.client.request<{ thread?: { turns?: Array<Record<string, unknown>> } }>('thread/read', {
        threadId: session.nativeThreadId,
        includeTurns: true,
      });
      const turns = response.thread?.turns ?? [];
      const turn = turns.at(-1);
      const state = readStatus(turn);
      const error = turn && turn.error ? boundedText((turn.error as { message?: unknown }).message ?? turn.error) : null;
      return { session, state, resultSummary: this.channels.get(session.nativeThreadId)?.latestSummary ?? null, error, observedAt: new Date().toISOString() };
    } catch (error) {
      return { session, state: 'UNKNOWN', error: redactExternalError(error), observedAt: new Date().toISOString() };
    }
  }

  async control(session: RuntimeSessionRef, command: ExecutionCommand): Promise<CommandReceipt> {
    if (command.type !== 'CANCEL') {
      return { accepted: false, state: 'UNSUPPORTED', error: 'Codex v0.130.0-alpha.5 has no confirmed RookieDSH input/resume implementation.' };
    }
    if (!session.nativeThreadId || !session.nativeRunId) {
      return { accepted: false, state: 'REJECTED', error: 'Codex session is missing a native thread or turn id.' };
    }
    try {
      await this.start();
      await this.client.request('turn/interrupt', { threadId: session.nativeThreadId, turnId: session.nativeRunId }, 15_000, true);
      return { accepted: true, state: 'ACCEPTED', error: null };
    } catch (error) {
      return { accepted: false, state: 'REJECTED', error: redactExternalError(error) };
    }
  }

  async *subscribe(session: RuntimeSessionRef, cursor?: string): AsyncIterable<NativeExecutionEvent> {
    if (!session.nativeThreadId) return;
    const channel = this.channels.get(session.nativeThreadId);
    if (!channel) return;
    let index = cursor ? Math.max(0, channel.history.findIndex((event) => event.sequence === cursor) + 1) : 0;
    while (true) {
      while (index < channel.history.length) {
        const event = channel.history[index++];
        yield event;
        if (event.type === 'execution.succeeded' || event.type === 'execution.failed' || event.type === 'execution.cancelled') return;
      }
      if (channel.closed) return;
      const event = await new Promise<NativeExecutionEvent | null>((resolve) => channel.waiters.push(resolve));
      if (!event) return;
    }
  }

  private handleServerRequest(request: JsonRpcServerRequest): void {
    const params = (request.params && typeof request.params === 'object' ? request.params : {}) as Record<string, unknown>;
    const threadId = typeof params.threadId === 'string' ? params.threadId : null;
    const session = threadId ? this.channels.get(threadId)?.session : null;
    if (session) {
      this.publish(session, 'approval.requested', { method: request.method, requestId: request.id, params: redactExternalValue(params) });
    }
    // v0.8.0 deliberately has no approval UI or auto-approval path. Explicitly
    // reject the request so Codex cannot wait indefinitely or gain permissions.
    this.client.respondToServerRequest(request.id, undefined, { code: -32000, message: 'RookieDSH approval boundary is not enabled.' });
  }

  private handleMessage(message: CodexServerMessage): void {
    if (!('method' in message)) return;
    const params = (message.params && typeof message.params === 'object' ? message.params : {}) as Record<string, unknown>;
    const threadId = typeof params.threadId === 'string' ? params.threadId : null;
    const channel = threadId ? this.channels.get(threadId) : undefined;
    if (!channel) return;
    const method = message.method;
    const item = params.item && typeof params.item === 'object' ? params.item as Record<string, unknown> : null;
    if (method === 'Turn/startedNotification' || method === 'turn/started') {
      const turn = params.turn && typeof params.turn === 'object' ? params.turn as { id?: unknown } : null;
      this.publish(channel.session, 'execution.started', { turnId: turn?.id ?? params.turnId ?? null });
      return;
    }
    if (method === 'Item/agentMessage/deltaNotification' || method === 'item/agentMessage/delta') {
      this.publish(channel.session, 'message.delta', { delta: boundedText(params.delta) });
      return;
    }
    if (method === 'Item/startedNotification' || method === 'item/started') {
      if (item?.type === 'commandExecution' || item?.type === 'fileChange') {
        this.publish(channel.session, 'tool.started', { itemId: item.id ?? null, itemType: item.type });
      }
      return;
    }
    if (method === 'Item/completedNotification' || method === 'item/completed') {
      if (item?.type === 'agentMessage') {
        const summary = boundedText(item.text, MAX_RESULT_LENGTH);
        channel.latestSummary = summary || channel.latestSummary;
        this.publish(channel.session, 'message.completed', { itemId: item.id ?? null, text: summary });
      } else if (item?.type === 'commandExecution' || item?.type === 'fileChange') {
        this.publish(channel.session, 'tool.completed', {
          itemId: item.id ?? null,
          itemType: item.type,
          status: item.status ?? null,
          exitCode: item.exitCode ?? null,
          output: boundedText(item.aggregatedOutput),
        });
      }
      return;
    }
    if (method === 'ErrorNotification' || method === 'error') {
      this.publish(channel.session, params.willRetry ? 'projection.degraded' : 'execution.failed', { error: redactExternalValue(params.error ?? params) });
      return;
    }
    if (method === 'Turn/completedNotification' || method === 'turn/completed') {
      const turn = params.turn && typeof params.turn === 'object' ? params.turn as Record<string, unknown> : params;
      const state = readStatus(turn);
      const type = state === 'SUCCEEDED' ? 'execution.succeeded' : state === 'CANCELLED' ? 'execution.cancelled' : 'execution.failed';
      const error = turn.error ? redactExternalValue(turn.error) : null;
      this.publish(channel.session, type, { state, error, resultSummary: channel.latestSummary });
    }
  }

  private publish(session: RuntimeSessionRef, type: string, payload: Record<string, unknown>): void {
    const channel = session.nativeThreadId ? this.channels.get(session.nativeThreadId) : undefined;
    if (!channel) return;
    const event: NativeExecutionEvent = {
      sequence: eventSequence(type, { ...payload, threadId: session.nativeThreadId ?? null, turnId: session.nativeRunId ?? null }),
      timestamp: new Date().toISOString(),
      type,
      session,
      payload: redactExternalValue(payload) as Record<string, unknown>,
    };
    if (channel.history.some((candidate) => candidate.sequence === event.sequence)) return;
    channel.history.push(event);
    if (channel.history.length > MAX_EVENT_HISTORY) channel.history.splice(0, channel.history.length - MAX_EVENT_HISTORY);
    const waiter = channel.waiters.shift();
    if (waiter) waiter(event);
  }
}
