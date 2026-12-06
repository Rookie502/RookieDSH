import type { CoreEvent, CoreMetadata, Workspace, WorkspaceCreateInput } from './coreTypes';

export type PlatformResourceType = 'RUNTIME' | 'MODEL_ENDPOINT' | 'MODEL' | 'WORKSPACE' | 'HUMAN' | 'SERVICE';
export type PlatformResourceStatus = 'ONLINE' | 'OFFLINE' | 'STALE' | 'AVAILABLE' | 'DISCOVERED' | 'LOADED' | 'STARTING' | 'STOPPING' | 'FAILED' | 'UNKNOWN';

export interface PlatformResource {
  id: string;
  type: PlatformResourceType;
  name: string;
  status: PlatformResourceStatus;
  capabilities: string[];
  metadata: CoreMetadata;
}

export type PlatformBindingType = 'WORKSPACE_RUNTIME' | 'WORKSPACE_MODEL' | 'RUNTIME_MODEL';

export interface PlatformBinding {
  id: string;
  sourceId: string;
  targetId: string;
  type: PlatformBindingType;
  createdAt: string;
  metadata: CoreMetadata;
}

export interface PlatformCapabilityRecord {
  resourceId: string;
  capabilities: string[];
  updatedAt: string;
}

export interface PlatformOverview {
  resourceCounts: Record<PlatformResourceType, number>;
  bindingCount: number;
  health: {
    runtime: PlatformResourceStatus;
    models: PlatformResourceStatus;
    updates: 'AVAILABLE' | 'CURRENT' | 'UNKNOWN';
  };
  operations: {
    activeTasks: number;
    runningTasks: number;
    recentRuns: number;
  };
  recentEvents: CoreEvent[];
}

export interface PlatformWorkspaceCreateInput extends WorkspaceCreateInput {}

export interface PlatformWorkspaceUpdateInput {
  name?: string;
  path?: string;
  metadata?: CoreMetadata;
}

export interface PlatformWorkspaceView extends Workspace {
  runtimeName: string | null;
  modelNames: string[];
  taskCount: number;
  activeTaskCount: number;
  runCount: number;
  recentEvents: CoreEvent[];
  recentRunCount: number;
}

export interface PlatformBindingInput {
  sourceId: string;
  targetId: string;
  type: PlatformBindingType;
  metadata?: CoreMetadata;
}
