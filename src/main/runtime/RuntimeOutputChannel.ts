import type { RuntimeLogEntry, RuntimeOutputBatch } from '@shared/types';

export type RuntimeOutputChannelListener = (batch: RuntimeOutputBatch) => void;

/** Batches output independently from Runtime lifecycle state. */
export class RuntimeOutputChannel {
  private pending: RuntimeLogEntry[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<RuntimeOutputChannelListener>();

  constructor(private readonly debounceMs = 100) {}

  push(entry: RuntimeLogEntry): void {
    this.pending.push({ ...entry });
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const entries = this.pending;
      this.pending = [];
      if (entries.length === 0) return;
      const batch = { entries: entries.map((item) => ({ ...item })) };
      for (const listener of this.listeners) listener(batch);
    }, this.debounceMs);
  }

  subscribe(listener: RuntimeOutputChannelListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = [];
  }
}
