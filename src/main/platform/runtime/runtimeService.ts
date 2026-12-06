import type { PlatformResource } from '@shared/platformTypes';
import { buildPlatformResources } from '../resources/resourceService';

export function listPlatformRuntimes(): PlatformResource[] {
  return buildPlatformResources().filter((resource) => resource.type === 'RUNTIME');
}
