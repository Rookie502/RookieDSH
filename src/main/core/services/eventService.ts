import type { CoreEvent, CoreEventInput } from '@shared/coreTypes';
import { getOverview } from '../store/coreOperations';
import { getCoreSnapshot } from '../store/coreStore';
import { emitPlatformEvent, listPlatformEvents } from '../../platform/events/eventBus';

export function listEvents(limit = 50): CoreEvent[] {
  return listPlatformEvents(limit);
}

export function recordEvent(input: CoreEventInput): CoreEvent {
  return emitPlatformEvent(input);
}

export function getCoreOverview() {
  return getOverview(getCoreSnapshot());
}
