export type ExecutionCapabilityState = 'SUPPORTED' | 'UNSUPPORTED' | 'UNKNOWN';

export interface ExecutionCapabilitySnapshot {
  runtimeId: string;
  adapterKind: string;
  dshVersion: string | null;
  checkedAt: string;
  createSession: ExecutionCapabilityState;
  submitInput: ExecutionCapabilityState;
  queryState: ExecutionCapabilityState;
  subscribeEvents: ExecutionCapabilityState;
  cancel: ExecutionCapabilityState;
  resume: ExecutionCapabilityState;
  permissionInput: ExecutionCapabilityState;
  source: string;
  compatibilityWarning: string | null;
}

export interface RuntimeSessionRef {
  runtimeId: string;
  adapterKind: string;
  nativeSessionId?: string;
  nativeThreadId?: string;
  nativeRunId?: string;
  adoptedAt: string;
  provenance: 'created' | 'adopted' | 'unknown';
}

export interface ExecutionRequest {
  runtimeId: string;
  taskId: string;
  prompt: string;
  workspaceId?: string;
  modelBindingId?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface ExecutionPreflightResult {
  ok: boolean;
  taskId: string | null;
  workspaceId: string | null;
  runtimeId: string | null;
  modelBindingId: string | null;
  capability: ExecutionCapabilitySnapshot | null;
  reason: string | null;
}

export interface ExecutionStartResult {
  run: import('./coreTypes').Run;
  dispatchKey: string;
  preflight: ExecutionPreflightResult;
}

export type DispatchState = 'ACCEPTED' | 'REJECTED' | 'UNSUPPORTED';

export interface DispatchReceipt {
  accepted: boolean;
  state: DispatchState;
  session: RuntimeSessionRef | null;
  error: string | null;
}

export type NativeExecutionState = 'UNKNOWN' | 'CREATED' | 'RUNNING' | 'WAITING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';

export interface NativeExecutionSnapshot {
  session: RuntimeSessionRef;
  state: NativeExecutionState;
  resultSummary?: string | null;
  error?: string | null;
  observedAt: string;
}

export type ExecutionCommand =
  | { type: 'CANCEL'; reason?: string }
  | { type: 'RESUME' }
  | { type: 'PROVIDE_INPUT'; requestId: string; value: string };

export interface CommandReceipt {
  accepted: boolean;
  state: 'ACCEPTED' | 'REJECTED' | 'UNSUPPORTED';
  error: string | null;
}

export interface NativeExecutionEvent {
  sequence: string;
  timestamp: string;
  type: string;
  session: RuntimeSessionRef;
  payload: Record<string, unknown>;
}
