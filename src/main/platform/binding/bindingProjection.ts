import type { CoreDatabaseDocument } from '../../core/types/coreTypes';
import type { PlatformBinding } from '@shared/platformTypes';
import { modelResourceId } from '../resources/resourceProjection';

export function projectPlatformBindings(database: Pick<CoreDatabaseDocument, 'workspaces' | 'runtimeModelBindings'>): PlatformBinding[] {
  const timestamp = new Date().toISOString();
  const bindings: PlatformBinding[] = [];
  for (const workspace of database.workspaces) {
    if (workspace.runtimeId) bindings.push({ id: `workspace-runtime:${workspace.id}`, sourceId: workspace.id, targetId: workspace.runtimeId, type: 'WORKSPACE_RUNTIME', createdAt: workspace.updatedAt, metadata: { source: 'workspace' } });
    if (workspace.modelEndpointId) bindings.push({ id: `workspace-model:${workspace.id}`, sourceId: workspace.id, targetId: workspace.modelEndpointId, type: 'WORKSPACE_MODEL', createdAt: workspace.updatedAt, metadata: { source: 'workspace' } });
  }
  for (const binding of database.runtimeModelBindings) bindings.push({
    id: `runtime-model:${binding.id}`,
    sourceId: binding.runtimeId,
    targetId: modelResourceId(binding.endpointId, binding.modelId),
    type: 'RUNTIME_MODEL',
    createdAt: binding.lastSyncedAt ?? timestamp,
    metadata: { endpointId: binding.endpointId, nativeProviderId: binding.nativeProviderId, modelId: binding.modelId, status: binding.status, lastError: binding.lastError },
  });
  return bindings;
}
