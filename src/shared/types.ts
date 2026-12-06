// Shared types between main, preload and renderer.

import type { Language, RookieDshConfig, UpdateConfig } from './configTypes';
import type { ModelEndpoint, ModelEndpointInput } from './modelTypes';
import type {
  DshCapabilitySet,
  DshCredentialStatus,
  DshProvider,
  DshProviderModelGroup,
  DshProviderSnapshot,
  RuntimeBindingInput,
  RuntimeModelBinding,
} from './runtimeBindingTypes';
import type { RuntimeInstance, RuntimeVersionInfo } from './runtimeRegistryTypes';
import type {
  RuntimeUpdateProgress,
  RuntimeUpdateResult,
  SoftwareVersion,
  UpdateHistory,
  UpdateStatus,
} from './updateTypes';
import type {
  CoreEvent,
  DeleteResult,
  EventSeverity,
  CoreOverview,
  OperationConflict,
  OperationConflictCode,
  Run,
  RunContextPreflight,
  RunCreateInput,
  RunUpdateInput,
  Task,
  TaskCreateInput,
  TaskPriority,
  TaskStatus,
  TaskStatusUpdateInput,
  TaskUpdateInput,
  TransitionOutcome,
  TransitionResult,
  Workspace,
  WorkspaceBindingInput,
  WorkspaceCreateInput,
  WorkspaceUpdateInput,
} from './coreTypes';
import type {
  PlatformBinding,
  PlatformBindingInput,
  PlatformOverview,
  PlatformResource,
  PlatformWorkspaceCreateInput,
  PlatformWorkspaceUpdateInput,
  PlatformWorkspaceView,
} from './platformTypes';
import type { RuntimeOperationConflict } from './runtimeOperationTypes';
import type {
  CommandReceipt,
  DispatchReceipt,
  ExecutionCapabilitySnapshot,
  ExecutionCommand,
  ExecutionRequest,
  ExecutionPreflightResult,
  ExecutionStartResult,
  NativeExecutionEvent,
  NativeExecutionSnapshot,
  RuntimeSessionRef,
} from './runtimeExecutionTypes';

export type {
  DshCapabilitySet,
  DshCredentialStatus,
  DshProvider,
  DshProviderModelGroup,
  DshProviderSnapshot,
  RuntimeBindingInput,
  RuntimeModelBinding,
};
export type { RuntimeOperation, RuntimeOperationConflictCode, RuntimeOperationConflict } from './runtimeOperationTypes';
export type {
  CommandReceipt,
  DispatchReceipt,
  ExecutionCapabilitySnapshot,
  ExecutionCommand,
  ExecutionRequest,
  ExecutionPreflightResult,
  ExecutionStartResult,
  NativeExecutionEvent,
  NativeExecutionSnapshot,
  RuntimeSessionRef,
};
export type {
  PlatformBinding,
  PlatformBindingInput,
  PlatformOverview,
  PlatformResource,
  PlatformWorkspaceCreateInput,
  PlatformWorkspaceUpdateInput,
  PlatformWorkspaceView,
};

export type {
  CoreEvent,
  DeleteResult,
  EventSeverity,
  CoreOverview,
  OperationConflict,
  OperationConflictCode,
  Run,
  RunContextPreflight,
  RunCreateInput,
  RunUpdateInput,
  Task,
  TaskCreateInput,
  TaskPriority,
  TaskStatus,
  TaskStatusUpdateInput,
  TaskUpdateInput,
  TransitionOutcome,
  TransitionResult,
  Workspace,
  WorkspaceBindingInput,
  WorkspaceCreateInput,
  WorkspaceUpdateInput,
};
export type {
  ModelEndpoint,
  ModelEndpointInput,
  RuntimeInstance,
  RuntimeVersionInfo,
  RuntimeUpdateProgress,
  RuntimeUpdateResult,
  SoftwareVersion,
  UpdateConfig,
  UpdateHistory,
  UpdateStatus,
};

export type RuntimeStatus = 'STOPPED' | 'STARTING' | 'RUNNING' | 'STOPPING' | 'FAILED';
export type RuntimeReadiness = 'NOT_STARTED' | 'PROCESS_RUNNING' | 'PORT_READY' | 'WEB_READY' | 'PAGE_READY';

export interface RuntimeInfo {
  status: RuntimeStatus;
  readiness: RuntimeReadiness;
  pid: number | null;
  url: string | null;
  error: string | null;
  startedAt: string | null;
}

export type RuntimeLogStream = 'stdout' | 'stderr' | 'system';

export interface RuntimeLogEntry {
  timestamp: string;
  stream: RuntimeLogStream;
  message: string;
}

/** Batched Runtime output notification; output is not a lifecycle transition. */
export interface RuntimeOutputBatch {
  entries: RuntimeLogEntry[];
}

export interface RuntimeDiagnosticEvent {
  timestamp: string;
  status: RuntimeStatus;
  message: string;
}

export interface RuntimeDiagnostics {
  lastStartTime: string | null;
  lastStopTime: string | null;
  lastError: string | null;
  /** Startup attempt duration in milliseconds. */
  startupDuration: number | null;
  restartCount: number;
  lastStatus: RuntimeStatus;
  lastStatusChangedAt: string | null;
  recentEvents: RuntimeDiagnosticEvent[];
}

export type ShellPage = 'harness' | 'runtime';

export interface FloatingPosition {
  right: number;
  bottom: number;
}

export type ControlCenterState = 'OPEN' | 'CLOSED';

/** Backwards-compatible name for code that still refers to the old state type. */
export type DshRuntimeState = RuntimeInfo;

export interface RookieDshApi {
  readonly appVersion: string;
  config: {
    get(): Promise<RookieDshConfig>;
    setLanguage(language: Language): Promise<Language>;
    setUpdatePreferences(config: UpdateConfig): Promise<UpdateConfig>;
  };
  runtime: {
    start(): Promise<void>;
    stop(): Promise<void>;
    restart(): Promise<void>;
    getStatus(): Promise<RuntimeInfo>;
    getLogs(): Promise<RuntimeLogEntry[]>;
    getDiagnostics(): Promise<RuntimeDiagnostics>;
    getCapabilities(): Promise<DshCapabilitySet>;
    onStatusChanged(listener: (info: RuntimeInfo) => void): () => void;
    onOutputChanged(listener: (batch: RuntimeOutputBatch) => void): () => void;
  };
  core: {
    getOverview(): Promise<CoreOverview>;
    workspaces: {
      create(input: WorkspaceCreateInput): Promise<Workspace>;
      list(): Promise<Workspace[]>;
      get(id: string): Promise<Workspace | null>;
      deleteMetadata(id: string): Promise<DeleteResult>;
      bind(id: string, input: WorkspaceBindingInput): Promise<Workspace>;
    };
    tasks: {
      create(input: TaskCreateInput): Promise<Task>;
      list(workspaceId?: string): Promise<Task[]>;
      get(id: string): Promise<Task | null>;
      updateStatus(id: string, input: TaskStatusUpdateInput): Promise<Task>;
    };
    runs: {
      create(input: RunCreateInput): Promise<Run>;
      list(taskId?: string): Promise<Run[]>;
      get(id: string): Promise<Run | null>;
    };
    events: {
      list(limit?: number): Promise<CoreEvent[]>;
    };
  };
  models: {
    list(): Promise<ModelEndpoint[]>;
    add(input: ModelEndpointInput): Promise<ModelEndpoint>;
    remove(id: string): Promise<DeleteResult>;
    check(id: string): Promise<ModelEndpoint>;
    discover(id: string): Promise<ModelEndpoint>;
  };
  runtimeProviders: {
    list(force?: boolean): Promise<DshProviderSnapshot>;
    refresh(): Promise<DshProviderSnapshot>;
    getModels(provider?: string): Promise<DshProviderModelGroup[]>;
    discover(input: { settingsNs: string; provider?: string; baseURL?: string; api?: string }): Promise<Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number }>>;
    getCredentialStatus(refs: string[]): Promise<Record<string, DshCredentialStatus>>;
    import(providerId: string): Promise<ModelEndpoint>;
    bind(input: RuntimeBindingInput): Promise<RuntimeModelBinding>;
    unbind(bindingId: string): Promise<boolean>;
    setCredential(ref: string, value: string): Promise<DshCredentialStatus>;
  };
  runtimes: {
    list(): Promise<RuntimeInstance[]>;
    checkVersion(): Promise<RuntimeVersionInfo>;
  };
  updates: {
    getStatus(): Promise<UpdateStatus>;
    check(): Promise<UpdateStatus>;
    updateRuntime(): Promise<RuntimeUpdateResult>;
    getHistory(): Promise<UpdateHistory[]>;
    getProgress(): Promise<RuntimeUpdateProgress>;
    onProgressChanged(listener: (progress: RuntimeUpdateProgress) => void): () => void;
  };
  platform: {
    resources: { list(): Promise<PlatformResource[]> };
    runtime: { list(): Promise<PlatformResource[]> };
    models: { list(): Promise<PlatformResource[]> };
    workspace: {
      list(): Promise<PlatformWorkspaceView[]>;
      create(input: PlatformWorkspaceCreateInput): Promise<PlatformWorkspaceView>;
      update(id: string, input: PlatformWorkspaceUpdateInput): Promise<PlatformWorkspaceView>;
      deleteMetadata(id: string): Promise<DeleteResult>;
      bind(id: string, input: PlatformBindingInput): Promise<PlatformWorkspaceView>;
    };
    bindings: {
      list(): Promise<PlatformBinding[]>;
      create(input: PlatformBindingInput): Promise<PlatformBinding>;
      remove(id: string): Promise<boolean>;
    };
    tasks: {
      list(workspaceId?: string): Promise<Task[]>;
      create(input: TaskCreateInput): Promise<Task>;
      get(id: string): Promise<Task | null>;
      update(id: string, input: TaskUpdateInput): Promise<Task>;
    };
    runs: {
      list(taskId?: string, workspaceId?: string): Promise<Run[]>;
      create(input: RunCreateInput): Promise<Run>;
      get(id: string): Promise<Run | null>;
      update(id: string, input: RunUpdateInput): Promise<Run>;
      preflight(input: { taskId?: string; runId?: string }): Promise<RunContextPreflight>;
    };
    events: {
      list(limit?: number): Promise<CoreEvent[]>;
      subscribe(listener: (event: CoreEvent) => void): () => void;
    };
    overview(): Promise<PlatformOverview>;
  };
  execution: {
    preflight(taskId: string): Promise<ExecutionPreflightResult>;
    startRun(taskId: string): Promise<ExecutionStartResult>;
    cancelRun(runId: string): Promise<CommandReceipt>;
  };
  shell: {
    setPage(page: ShellPage): void;
    getFloatingPosition(): Promise<FloatingPosition>;
    setFloatingPosition(position: FloatingPosition): void;
    beginFloatingDrag(): void;
    endFloatingDrag(): void;
    toggleControlCenter(): void;
    getControlCenterState(): Promise<ControlCenterState>;
    setControlCenterWidth(width: number): void;
    saveControlCenterWidth(width: number): Promise<number>;
    onControlCenterStateChanged(listener: (state: ControlCenterState) => void): () => void;
  };
}

declare global {
  interface Window {
    rookiedsh?: RookieDshApi;
  }
}
