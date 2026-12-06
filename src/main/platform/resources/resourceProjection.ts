import type { Workspace, CoreMetadata } from '@shared/coreTypes';
import type { ModelEndpoint } from '@shared/modelTypes';
import type { RuntimeInstance } from '@shared/runtimeRegistryTypes';
import type { PlatformResource, PlatformResourceStatus } from '@shared/platformTypes';
import { deriveEndpointStatus } from '../../models/endpointHealth';

function runtimeStatus(status: string): PlatformResourceStatus {
  if (status === 'RUNNING') return 'ONLINE';
  if (status === 'STARTING') return 'STARTING';
  if (status === 'STOPPING') return 'STOPPING';
  if (status === 'FAILED') return 'FAILED';
  return 'OFFLINE';
}

function endpointStatus(endpoint: ModelEndpoint): PlatformResourceStatus {
  const status = endpoint.status === 'CHECKING'
    ? endpoint.status
    : deriveEndpointStatus(endpoint.lastKnownStatus ?? endpoint.status, endpoint.lastCheckedAt);
  if (status === 'ONLINE') return 'ONLINE';
  if (status === 'OFFLINE') return 'OFFLINE';
  if (status === 'STALE') return 'STALE';
  return 'UNKNOWN';
}

function modelStatus(endpoint: ModelEndpoint, model: string): PlatformResourceStatus {
  const state = endpoint.modelStates?.[model] ?? 'DISCOVERED';
  if (state === 'LOADED') return 'LOADED';
  if (state === 'AVAILABLE') return 'AVAILABLE';
  if (state === 'UNKNOWN') return 'UNKNOWN';
  return 'DISCOVERED';
}

function metadata(values: CoreMetadata): CoreMetadata {
  return values;
}

export function modelResourceId(endpointId: string, modelId: string): string {
  return `model:${endpointId}:${encodeURIComponent(modelId)}`;
}

export function projectPlatformResources(input: {
  runtimes: RuntimeInstance[];
  endpoints: ModelEndpoint[];
  workspaces: Workspace[];
}): PlatformResource[] {
  const resources: PlatformResource[] = [];
  for (const runtime of input.runtimes) {
    resources.push({
      id: runtime.id,
      type: 'RUNTIME',
      name: runtime.id === 'deepseek-harness' ? 'DeepSeek Harness' : runtime.id === 'codex' ? 'Codex' : runtime.id,
      status: runtimeStatus(runtime.status),
      capabilities: [...runtime.capabilities],
      metadata: metadata({
        version: runtime.version,
        runtimeType: runtime.type,
        adapter: runtime.id === 'deepseek-harness' ? 'DeepSeekHarnessAdapter' : runtime.id === 'codex' ? 'CodexAdapter' : null,
        readiness: typeof runtime.nativeMetadata.readiness === 'string' ? runtime.nativeMetadata.readiness : null,
        pid: typeof runtime.nativeMetadata.pid === 'number' ? runtime.nativeMetadata.pid : null,
        url: typeof runtime.nativeMetadata.url === 'string' ? runtime.nativeMetadata.url : null,
      }),
    });
  }
  for (const endpoint of input.endpoints) {
    resources.push({
      id: endpoint.id,
      type: 'MODEL_ENDPOINT',
      name: endpoint.name,
      status: endpointStatus(endpoint),
      capabilities: ['modelDiscovery', endpoint.protocol],
      metadata: metadata({
        baseUrl: endpoint.baseUrl,
        endpointType: endpoint.type,
        modelCount: endpoint.models.length,
        lastCheckedAt: endpoint.lastCheckedAt,
        lastError: endpoint.lastError,
      }),
    });
    for (const model of endpoint.models) resources.push({
      id: modelResourceId(endpoint.id, model),
      type: 'MODEL',
      name: model,
      status: modelStatus(endpoint, model),
      capabilities: ['chat', 'streaming'],
      metadata: metadata({
        endpointId: endpoint.id,
        modelId: model,
        contextWindow: null,
        loadedStateSupported: endpoint.supportsLoadedModelQuery === true,
      }),
    });
  }
  for (const workspace of input.workspaces) resources.push({
    id: workspace.id,
    type: 'WORKSPACE',
    name: workspace.name,
    status: 'AVAILABLE',
    capabilities: ['metadata', 'runtimeBinding', 'modelBinding'],
    metadata: metadata({
      path: workspace.path,
      runtimeId: workspace.runtimeId ?? null,
      modelEndpointId: workspace.modelEndpointId ?? null,
    }),
  });
  resources.push({ id: 'human:architect', type: 'HUMAN', name: 'Human Architect', status: 'AVAILABLE', capabilities: ['planning', 'review', 'approval', 'decision'], metadata: { role: 'human' } });
  resources.push({ id: 'service:rookiedsh', type: 'SERVICE', name: 'RookieDSH Platform', status: 'ONLINE', capabilities: ['resourceRegistry', 'runtimeManagement', 'bindingManagement'], metadata: { localFirst: true } });
  return resources;
}
