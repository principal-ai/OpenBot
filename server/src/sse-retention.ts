import type { ThreadStore } from "./sse-thread-store";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes conversations SSE mode has kept longer than it was told to.
 *
 * A conversation's age is the time of its last run, so one somebody still uses is never deleted, and
 * one nobody has touched in `days` is. Runs once at start-up and then every `intervalMs`. A failure is
 * logged and the next sweep tries again: keeping a conversation a little longer is the safe mistake.
 */
export function startSseRetention(options: {
  store: Pick<ThreadStore, "pruneOlderThan">;
  days: number;
  intervalMs?: number;
  now?: () => number;
  log?: (event: Record<string, unknown>) => void;
}): { runOnce(): Promise<number>; stop(): void } {
  const {
    store,
    days,
    intervalMs = DAY_MS,
    now = Date.now,
    log = (event) => console.log(JSON.stringify(event)),
  } = options;

  const runOnce = async (): Promise<number> => {
    try {
      const deleted = await store.pruneOlderThan(now() - days * DAY_MS);
      if (deleted > 0) {
        log({ type: "sse-threads-pruned", deleted, olderThanDays: days });
      }
      return deleted;
    } catch (error) {
      log({
        type: "sse-threads-prune-failed",
        error: error instanceof Error ? error.name : "unknown",
      });
      return 0;
    }
  };

  // Not awaited: the first sweep must not hold up the server starting.
  void runOnce();
  const timer = setInterval(() => void runOnce(), intervalMs);
  // A sweep timer is never a reason for the process to stay up.
  timer.unref?.();

  return { runOnce, stop: () => clearInterval(timer) };
}
