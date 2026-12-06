import { randomUUID } from 'node:crypto';
import type { CoreEvent, CoreEventInput } from '@shared/coreTypes';
import { appendEventRecord } from '../../core/store/coreOperations';
import type { CoreDatabaseDocument } from '../../core/types/coreTypes';
import { getCoreSnapshot, updateCoreSnapshot } from '../../core/store/coreStore';

export type PlatformEventListener = (event: CoreEvent) => void;

const listeners = new Set<PlatformEventListener>();

export interface PlatformCommitContext {
  timestamp: string;
  appendEvent(input: CoreEventInput): CoreEvent;
}

export interface PlatformCommitResult<T> {
  value: T;
  event: CoreEvent | null;
  eventCreated: boolean;
}

function notify(event: CoreEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      console.warn(`RookieDSH: platform event listener failed (${String(error)}).`);
    }
  }
}

/**
 * Commits canonical state and its audit event in one database transaction.
 * Listeners are notified only after the durable database commit succeeds.
 */
export function commitPlatformMutation<T>(
  mutate: (database: CoreDatabaseDocument, context: PlatformCommitContext) => T,
): PlatformCommitResult<T> {
  const timestamp = new Date().toISOString();
  let value: T | null = null;
  let committedEvent: CoreEvent | null = null;
  let eventCreated = false;
  updateCoreSnapshot((database) => {
    value = mutate(database, {
      timestamp,
      appendEvent: (input) => {
        const appended = appendEventRecord(database, input, randomUUID(), timestamp);
        committedEvent = appended.event;
        eventCreated = appended.created;
        return appended.event;
      },
    });
  });
  if (value === null) throw new Error('Platform mutation did not produce a value.');
  if (committedEvent && eventCreated) notify(committedEvent);
  return { value, event: committedEvent, eventCreated };
}

export function emitPlatformEvent(input: CoreEventInput): CoreEvent {
  const committed = commitPlatformMutation((_database, context) => context.appendEvent(input));
  return committed.event ?? committed.value;
}

export function listPlatformEvents(limit = 50): CoreEvent[] {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  return getCoreSnapshot().events.slice(-safeLimit).reverse();
}

export function subscribePlatformEvents(listener: PlatformEventListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
