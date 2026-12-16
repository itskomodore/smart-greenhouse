import type { Logger } from '../../../infrastructure/logger.js';

const MAX_PENDING = 100;
const RETRY_MS = 5_000;

/** Best-effort bounded archival, independent of controller timing and database health. */
export function createArchiveQueue(log: Pick<Logger, 'warn'>) {
  const pending: Array<() => Promise<void>> = [];
  let stopped = false;
  let working = false;
  let retry: NodeJS.Timeout | undefined;

  async function drain(): Promise<void> {
    if (stopped || working || retry) return;
    working = true;
    try {
      while (!stopped && pending.length > 0) {
        const write = pending.shift()!;
        try {
          await write();
        } catch (err) {
          if (stopped) return;
          log.warn({ err }, 'weather archive write failed; retrying');
          if (pending.length < MAX_PENDING) pending.unshift(write);
          retry = setTimeout(() => {
            retry = undefined;
            void drain();
          }, RETRY_MS);
          retry.unref();
          return;
        }
      }
    } finally {
      working = false;
    }
  }

  return {
    enqueue(write: () => Promise<void>): void {
      if (stopped) return;
      if (pending.length >= MAX_PENDING) {
        pending.shift();
        log.warn('weather archive backlog full; dropped oldest write');
      }
      pending.push(write);
      void drain();
    },
    stop(): void {
      stopped = true;
      clearTimeout(retry);
      pending.length = 0;
    },
  };
}
