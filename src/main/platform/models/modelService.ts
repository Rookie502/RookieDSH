import type { PlatformResource } from '@shared/platformTypes';
import { buildPlatformResources } from '../resources/resourceService';

export function listPlatformModels(): PlatformResource[] {
  return buildPlatformResources().filter((resource) => resource.type === 'MODEL_ENDPOINT' || resource.type === 'MODEL');
}
