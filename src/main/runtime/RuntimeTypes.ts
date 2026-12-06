import type { RuntimeInfo, RuntimeOutputBatch } from '@shared/types';

export type {
  RuntimeInfo,
  RuntimeLogEntry,
  RuntimeLogStream,
  RuntimeOutputBatch,
  RuntimeReadiness,
  RuntimeStatus,
} from '@shared/types';

export interface RuntimeLaunchSpec {
  command: string;
  args: string[];
  shell?: boolean;
  label: string;
}

export type RuntimeStatusListener = (info: RuntimeInfo) => void;
export type RuntimeOutputListener = (batch: RuntimeOutputBatch) => void;

export const INITIAL_RUNTIME_INFO: RuntimeInfo = {
  status: 'STOPPED',
  readiness: 'NOT_STARTED',
  pid: null,
  url: null,
  error: null,
  startedAt: null,
};
