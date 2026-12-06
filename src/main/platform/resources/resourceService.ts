import type { PlatformResource } from '@shared/platformTypes';
import { getCoreSnapshot } from '../../core/store/coreStore';
import { listModelEndpoints } from '../../models/ModelRegistry';
import { listRuntimeInstances } from '../../runtime/RuntimeRegistry';
import { projectPlatformResources } from './resourceProjection';

export function buildPlatformResources(): PlatformResource[] {
  const database = getCoreSnapshot();
  return projectPlatformResources({
    runtimes: listRuntimeInstances(),
    endpoints: listModelEndpoints(),
    workspaces: database.workspaces,
  });
}

/** Platform resources are rebuilt from canonical collections and never persisted by reads. */
export function listPlatformResources(): PlatformResource[] {
  return buildPlatformResources();
}
