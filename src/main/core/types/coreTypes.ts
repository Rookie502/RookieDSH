import type {
  CoreEvent,
  CoreEventInput,
  CoreMetadata,
  CoreOverview,
  DeleteResult,
  OperationConflict,
  OperationConflictCode,
  Run,
  RunContextPreflight,
  RunCreateInput,
  RunUpdateInput,
  RunStatus,
  RuntimeType,
  Task,
  TaskCreateInput,
  TaskPriority,
  TaskStatus,
  TaskStatusUpdateInput,
  TransitionOutcome,
  TransitionResult,
  TaskUpdateInput,
  Workspace,
  WorkspaceBindingInput,
  WorkspaceCreateInput,
  WorkspaceUpdateInput,
} from '@shared/coreTypes';

export type {
  CoreEvent,
  CoreEventInput,
  CoreMetadata,
  CoreOverview,
  DeleteResult,
  OperationConflict,
  OperationConflictCode,
  Run,
  RunContextPreflight,
  RunCreateInput,
  RunUpdateInput,
  RunStatus,
  RuntimeType,
  Task,
  TaskCreateInput,
  TaskPriority,
  TaskStatus,
  TaskStatusUpdateInput,
  TransitionOutcome,
  TransitionResult,
  TaskUpdateInput,
  Workspace,
  WorkspaceBindingInput,
  WorkspaceCreateInput,
  WorkspaceUpdateInput,
};

export interface CoreDatabaseDocument {
  storageFormat: 'json-v1';
  schemaVersion: number;
  workspaces: Workspace[];
  tasks: Task[];
  runs: Run[];
  events: CoreEvent[];
  runtimeInstances: import('@shared/runtimeRegistryTypes').RuntimeInstance[];
  modelEndpoints: import('@shared/modelTypes').ModelEndpoint[];
  softwareVersions: import('@shared/updateTypes').SoftwareVersion[];
  updateChecks: import('@shared/updateTypes').UpdateCheck[];
  updateHistory: import('@shared/updateTypes').UpdateHistory[];
  runtimeModelBindings: import('@shared/runtimeBindingTypes').RuntimeModelBinding[];
  resources: import('@shared/platformTypes').PlatformResource[];
  bindings: import('@shared/platformTypes').PlatformBinding[];
  capabilities: import('@shared/platformTypes').PlatformCapabilityRecord[];
  taskMetadata: Record<string, CoreMetadata>;
  runMetadata: Record<string, CoreMetadata>;
}
