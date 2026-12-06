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

/**
 * Future task-execution boundary. Runtime hosting and task execution remain
 * separate; an adapter may expose no port when its native API is unavailable.
 */
export interface RuntimeExecutionPort {
  capabilities(): Promise<ExecutionCapabilitySnapshot>;
  create(request: ExecutionRequest): Promise<DispatchReceipt>;
  query(sessionRef: RuntimeSessionRef): Promise<NativeExecutionSnapshot>;
  control(sessionRef: RuntimeSessionRef, command: ExecutionCommand): Promise<CommandReceipt>;
  subscribe(sessionRef: RuntimeSessionRef, cursor?: string): AsyncIterable<NativeExecutionEvent>;
}
