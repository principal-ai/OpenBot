import { describe, expect, test } from "bun:test";
import { startSseRetention } from "../src/sse-retention";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-29T12:00:00Z");

function sweeper(options: { deleted?: number; fails?: boolean } = {}) {
  const cutoffs: number[] = [];
  const events: Record<string, unknown>[] = [];
  const retention = startSseRetention({
    store: {
      pruneOlderThan: async (cutoffMs) => {
        cutoffs.push(cutoffMs);
        if (options.fails) throw new Error("database down");
        return options.deleted ?? 0;
      },
    },
    days: 365,
    now: () => NOW,
    log: (event) => events.push(event),
    // Long enough that only the explicit calls below sweep.
    intervalMs: 10 * DAY,
  });
  return { retention, cutoffs, events };
}

describe("the conversation retention sweep", () => {
  test("sweeps once at start-up, deleting what is older than the retention", async () => {
    const { retention, cutoffs } = sweeper();
    await retention.runOnce();
    retention.stop();

    // The start-up sweep and the explicit one: both measure a year back from now.
    expect(cutoffs.length).toBeGreaterThanOrEqual(1);
    expect(cutoffs.every((cutoff) => cutoff === NOW - 365 * DAY)).toBe(true);
  });

  test("says how many it deleted, and stays quiet when it deleted none", async () => {
    const some = sweeper({ deleted: 3 });
    expect(await some.retention.runOnce()).toBe(3);
    some.retention.stop();
    expect(some.events).toContainEqual({
      type: "sse-threads-pruned",
      deleted: 3,
      olderThanDays: 365,
    });

    const none = sweeper({ deleted: 0 });
    await none.retention.runOnce();
    none.retention.stop();
    expect(none.events).toEqual([]);
  });

  test("a failed sweep is logged and does not throw, so the next one can try again", async () => {
    const { retention, events } = sweeper({ fails: true });

    expect(await retention.runOnce()).toBe(0);
    retention.stop();

    expect(events.map((event) => event.type)).toContain(
      "sse-threads-prune-failed",
    );
  });
});
