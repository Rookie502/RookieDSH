import type { RuntimeInfo, RuntimeStatus } from '@shared/types';
import type { DshCapabilitySet } from '@shared/runtimeBindingTypes';
import type { RuntimeExecutionPort } from '../execution/RuntimeExecutionPort';

export interface RuntimeDescription {
  id: string;
  name: string;
  type: string;
  capabilities: DshCapabilitySet;
}

export interface RuntimeAdapter {
  describe(): Promise<RuntimeDescription>;
  detect(): Promise<boolean>;
  getStatus(): RuntimeInfo;
  getVersion(): Promise<string | null>;
  getCapabilities(): Promise<DshCapabilitySet>;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  /** Null means this runtime has no confirmed structured execution surface. */
  getExecutionPort?(): RuntimeExecutionPort | null;
}

export type { RuntimeInfo, RuntimeStatus };
