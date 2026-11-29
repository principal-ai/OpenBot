import { describe, expect, test } from "bun:test";
import { createLocalIntelligence } from "../src/sse-local-intelligence";

const noThreads = { getThreadMessages: () => [] };

function locks(now = { t: 1_000_000 }) {
  return {
    now,
    intelligence: createLocalIntelligence(
      () => noThreads,
      () => now.t,
    ),
  };
}

const lock = (runId: string, threadId = "thread_1") => ({
  threadId,
  runId,
  userId: "user_1",
  agentId: "bot_1",
  ttlSeconds: 60,
});

describe("the local thread lock", () => {
  test("refuses a second turn on a thread, whatever its run id", async () => {
    const { intelligence } = locks();
    await intelligence.ɵacquireThreadLock(lock("run_a"));
    await expect(
      intelligence.ɵacquireThreadLock(lock("run_b")),
    ).rejects.toThrow("already has a running turn");
  });

  test("lets different threads run at once", async () => {
    const { intelligence } = locks();
    await intelligence.ɵacquireThreadLock(lock("run_a", "thread_1"));
    await intelligence.ɵacquireThreadLock(lock("run_b", "thread_2"));
  });

  test("frees the thread when the holder releases it", async () => {
    const { intelligence } = locks();
    await intelligence.ɵacquireThreadLock(lock("run_a"));
    await intelligence.ɵcleanupThreadLock({
      threadId: "thread_1",
      runId: "run_a",
    });
    await intelligence.ɵacquireThreadLock(lock("run_b"));
  });

  test("ignores a release from a turn that does not hold it", async () => {
    const { intelligence } = locks();
    await intelligence.ɵacquireThreadLock(lock("run_a"));
    await intelligence.ɵcleanupThreadLock({
      threadId: "thread_1",
      runId: "run_b",
    });
    await expect(
      intelligence.ɵacquireThreadLock(lock("run_c")),
    ).rejects.toThrow("already has a running turn");
  });

  test("only the holder can renew, and renewing pushes the expiry out", async () => {
    const { intelligence, now } = locks();
    await intelligence.ɵacquireThreadLock(lock("run_a"));
    await expect(
      intelligence.ɵrenewThreadLock({
        threadId: "thread_1",
        runId: "run_b",
        ttlSeconds: 60,
      }),
    ).rejects.toThrow("No lock held");

    now.t += 50_000;
    await intelligence.ɵrenewThreadLock({
      threadId: "thread_1",
      runId: "run_a",
      ttlSeconds: 60,
    });
    now.t += 50_000;
    // 100 seconds on, but renewed at 50: still held.
    await expect(
      intelligence.ɵacquireThreadLock(lock("run_b")),
    ).rejects.toThrow("already has a running turn");
  });

  test("a lock nobody renews expires, so a crashed turn cannot hold a thread forever", async () => {
    const { intelligence, now } = locks();
    await intelligence.ɵacquireThreadLock(lock("run_a"));
    now.t += 61_000;
    await intelligence.ɵacquireThreadLock(lock("run_b"));
  });

  test("the same run can acquire again, as a retry of its own", async () => {
    const { intelligence } = locks();
    await intelligence.ɵacquireThreadLock(lock("run_a"));
    await intelligence.ɵacquireThreadLock(lock("run_a"));
  });
});

describe("the local thread history", () => {
  test("asks the runner as the person, and converts tool calls to the shape a turn seeds from", async () => {
    const asked: unknown[] = [];
    const intelligence = createLocalIntelligence(() => ({
      getThreadMessages: (threadId, scope) => {
        asked.push({ threadId, scope });
        return [
          { id: "m1", role: "user", content: "Search for x" },
          {
            id: "m2",
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "search", arguments: '{"q":"x"}' },
              },
            ],
          },
          { id: "m3", role: "tool", content: "found", toolCallId: "call_1" },
        ];
      },
    }));

    const { messages } = await intelligence.getThreadMessages({
      threadId: "thread_1",
      userId: "user_1",
    });

    expect(asked).toEqual([
      { threadId: "thread_1", scope: { ownerId: "user_1" } },
    ]);
    expect(messages).toEqual([
      { id: "m1", role: "user", content: "Search for x" },
      {
        id: "m2",
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "search", args: '{"q":"x"}' }],
      },
      { id: "m3", role: "tool", content: "found", toolCallId: "call_1" },
    ]);
  });

  test("an unknown thread is an empty history, not an error", async () => {
    const { intelligence } = locks();
    expect(
      await intelligence.getThreadMessages({
        threadId: "none",
        userId: "user_1",
      }),
    ).toEqual({
      messages: [],
    });
  });
});
