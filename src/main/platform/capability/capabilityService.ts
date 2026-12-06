import type { PlatformCapabilityRecord, PlatformResource } from '@shared/platformTypes';

export function projectPlatformCapabilities(resources: PlatformResource[], updatedAt = new Date().toISOString()): PlatformCapabilityRecord[] {
  return resources.map((resource) => ({
    resourceId: resource.id,
    capabilities: [...resource.capabilities],
    updatedAt,
  }));
}
