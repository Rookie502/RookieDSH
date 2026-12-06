import type { CoreDatabaseDocument } from '../../core/types/coreTypes';
import type { PlatformBinding, PlatformCapabilityRecord, PlatformResource } from '@shared/platformTypes';

export const PLATFORM_SCHEMA_VERSION = 7;

export function migrateToPlatformFoundationSchema(
  database: Omit<CoreDatabaseDocument, 'schemaVersion' | 'resources' | 'bindings' | 'capabilities'> & {
    schemaVersion: number;
    resources?: PlatformResource[];
    bindings?: PlatformBinding[];
    capabilities?: PlatformCapabilityRecord[];
  },
): CoreDatabaseDocument {
  return {
    ...database,
    schemaVersion: PLATFORM_SCHEMA_VERSION,
    resources: Array.isArray(database.resources) ? database.resources : [],
    bindings: Array.isArray(database.bindings) ? database.bindings : [],
    capabilities: Array.isArray(database.capabilities) ? database.capabilities : [],
    taskMetadata: database.taskMetadata ?? {},
    runMetadata: database.runMetadata ?? {},
  };
}
