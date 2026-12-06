import type {
  RuntimeOperation,
  RuntimeOperationConflict,
} from '@shared/runtimeOperationTypes';

export class RuntimeOperationConflictError extends Error {
  readonly conflict: RuntimeOperationConflict;

  constructor(conflict: RuntimeOperationConflict) {
    super(conflict.message);
    this.name = 'RuntimeOperationConflictError';
    this.conflict = conflict;
  }
}

interface ActiveOperation {
  operation: RuntimeOperation;
  promise: Promise<unknown>;
}

/**
 * Main-process ownership gate for Runtime mutations. It is intentionally
 * in-memory: Electron Main is the single owner and no durable lease is
 * needed for this local process.
 */
export class RuntimeOperationCoordinator {
  private active: ActiveOperation | null = null;
  private quitting = false;
  private quitPromise: Promise<void> | null = null;

  getActiveOperation(): RuntimeOperation | null {
    return this.active?.operation ?? null;
  }

  isQuitting(): boolean {
    return this.quitting;
  }

  run<T>(operation: Exclude<RuntimeOperation, 'APP_QUIT'>, task: () => Promise<T>): Promise<T> {
    if (this.quitting) return Promise.reject(this.conflict('APP_QUIT_IN_PROGRESS', operation, null));

    if (this.active) {
      if (this.active.operation === operation && (operation === 'START' || operation === 'STOP' || operation === 'UPDATE')) {
        return this.active.promise as Promise<T>;
      }
      return Promise.reject(this.conflict('RUNTIME_BUSY', operation, this.active.operation));
    }

    const promise = Promise.resolve().then(task);
    this.active = { operation, promise };
    void promise.finally(() => {
      if (this.active?.promise === promise) this.active = null;
    }).catch(() => undefined);
    return promise;
  }

  /** Begin quit once, wait for an in-flight mutation, then run cleanup. */
  requestQuit(cleanup: () => Promise<void>): Promise<void> {
    if (this.quitPromise) return this.quitPromise;
    this.quitting = true;
    const active = this.active?.promise;
    this.quitPromise = (async () => {
      if (active) await active.catch(() => undefined);
      await cleanup();
    })();
    return this.quitPromise;
  }

  private conflict(
    code: RuntimeOperationConflict['code'],
    requested: RuntimeOperation,
    active: RuntimeOperation | null,
  ): RuntimeOperationConflictError {
    const message = code === 'APP_QUIT_IN_PROGRESS'
      ? `Runtime operation ${requested} is unavailable because application quit is in progress.`
      : `Runtime operation ${requested} is unavailable while ${active ?? 'another operation'} is active.`;
    return new RuntimeOperationConflictError({ code, requested, active, message });
  }
}
