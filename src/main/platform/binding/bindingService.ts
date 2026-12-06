import { randomUUID } from 'node:crypto';
import type { PlatformBinding, PlatformBindingInput } from '@shared/platformTypes';
import { getCoreSnapshot, updateCoreSnapshot } from '../../core/store/coreStore';
import { projectPlatformBindings } from './bindingProjection';

function isDerivedCompatibilityBinding(binding: PlatformBinding): boolean {
  return binding.id.startsWith('workspace-runtime:')
    || binding.id.startsWith('workspace-model:')
    || binding.id.startsWith('runtime-model:')
    || binding.metadata.source === 'workspace';
}

function isCanonicalModelResource(database: ReturnType<typeof getCoreSnapshot>, targetId: string): boolean {
  return database.modelEndpoints.some((endpoint) => endpoint.models.some((model) => targetId === `model:${endpoint.id}:${encodeURIComponent(model)}`));
}

function explicitBindingIsValid(database: ReturnType<typeof getCoreSnapshot>, binding: PlatformBinding): boolean {
  if (binding.type === 'WORKSPACE_RUNTIME') return database.workspaces.some((workspace) => workspace.id === binding.sourceId)
    && database.runtimeInstances.some((runtime) => runtime.id === binding.targetId);
  if (binding.type === 'WORKSPACE_MODEL') return database.workspaces.some((workspace) => workspace.id === binding.sourceId)
    && database.modelEndpoints.some((endpoint) => endpoint.id === binding.targetId);
  return database.runtimeInstances.some((runtime) => runtime.id === binding.sourceId)
    && isCanonicalModelResource(database, binding.targetId);
}

/** Returns derived graph edges plus explicitly persisted manual annotations; never writes during a read. */
export function listPlatformBindings(): PlatformBinding[] {
  const database = getCoreSnapshot();
  const derived = projectPlatformBindings(database);
  const explicit = database.bindings
    .filter((binding) => !isDerivedCompatibilityBinding(binding))
    .filter((binding) => explicitBindingIsValid(database, binding));
  return [...derived, ...explicit];
}

export function createPlatformBinding(input: PlatformBindingInput): PlatformBinding {
  const binding: PlatformBinding = {
    id: `manual:${randomUUID()}`,
    sourceId: input.sourceId,
    targetId: input.targetId,
    type: input.type,
    createdAt: new Date().toISOString(),
    metadata: { ...(input.metadata ?? {}), bindingOrigin: 'EXPLICIT' },
  };
  updateCoreSnapshot((database) => {
    if (binding.type === 'WORKSPACE_RUNTIME') {
      if (!database.workspaces.some((workspace) => workspace.id === binding.sourceId)) throw new Error(`Workspace not found: ${binding.sourceId}`);
      if (!database.runtimeInstances.some((runtime) => runtime.id === binding.targetId)) throw new Error(`Runtime not found: ${binding.targetId}`);
    }
    if (binding.type === 'WORKSPACE_MODEL') {
      if (!database.workspaces.some((workspace) => workspace.id === binding.sourceId)) throw new Error(`Workspace not found: ${binding.sourceId}`);
      if (!database.modelEndpoints.some((endpoint) => endpoint.id === binding.targetId)) throw new Error(`Model endpoint not found: ${binding.targetId}`);
    }
    if (binding.type === 'RUNTIME_MODEL') {
      if (!database.runtimeInstances.some((runtime) => runtime.id === binding.sourceId)) throw new Error(`Runtime not found: ${binding.sourceId}`);
      if (!isCanonicalModelResource(database, binding.targetId)) throw new Error('Runtime model bindings must target a canonical model resource.');
    }
    database.bindings.push(binding);
  });
  return binding;
}

export function removePlatformBinding(id: string): boolean {
  let removed = false;
  updateCoreSnapshot((database) => {
    const index = database.bindings.findIndex((binding) => binding.id === id);
    if (index < 0) return;
    database.bindings.splice(index, 1);
    removed = true;
  });
  return removed;
}

export function removePlatformBindingsForSource(sourceId: string): void {
  updateCoreSnapshot((database) => {
    database.bindings = database.bindings.filter((binding) => binding.sourceId !== sourceId || isDerivedCompatibilityBinding(binding));
  });
}
