import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type BaseEvent, EventType } from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { eq, inArray } from "drizzle-orm";
import { Observable } from "rxjs";
import { AbstractAgent, type RunAgentInput } from "@ag-ui/client";
import { createDatabase } from "../src/db/client";
import { sseThreadRuns, sseThreads } from "../src/db/schema";
import { PersistentAgentRunner } from "../src/sse-persistent-runner";
import { createSseThreadStore, scrubForJson } from "../src/sse-thread-store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createSseThreadStore(database);
const created: string[] = [];
const freshThread = () => {
  const id = `thread_it_${randomUUID()}`;
  created.push(id);
  return id;
};

afterAll(async () => {
  if (created.length)
    await database
      .delete(sseThreads)
      .where(inArray(sseThreads.threadId, created));
  await database.$client.close();
});

const run = (runId: string, createdAtMs: number, text = "hello") => ({
  runId,
  agentId: "bot_helper",
  parentRunId: null,
  events: [{ type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: text }],
  createdAtMs,
});

describe("the thread store on Postgres", () => {
  test("a saved thread reads back with its owner, its conversation and its runs in order", async () => {
    const threadId = freshThread();
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [{ id: "1", role: "user", content: "hi" }],
      run: run("run_2", 2000),
    });
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [
        { id: "1", role: "user", content: "hi" },
        { id: "2", role: "assistant", content: "yo" },
      ],
      run: run("run_1", 1000),
    });

    const thread = await store.load(threadId);

    expect(thread?.ownerId).toBe("user_a");
    expect(thread?.messages).toHaveLength(2);
    expect(thread?.runs.map((r) => r.runId)).toEqual(["run_1", "run_2"]);
  });

  test("saving the same run again updates it instead of adding a second", async () => {
    const threadId = freshThread();
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000, "first"),
    });
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000, "second"),
    });

    const thread = await store.load(threadId);

    expect(thread?.runs).toHaveLength(1);
    expect(thread?.runs[0]?.events[0]?.delta).toBe("second");
  });

  test("a later save never moves the owner", async () => {
    const threadId = freshThread();
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000),
    });
    await store.save({
      threadId,
      ownerId: "user_b",
      messages: [],
      run: run("run_2", 2000),
    });

    expect((await store.load(threadId))?.ownerId).toBe("user_a");
  });

  test("the runtime's server owner, which holds a NUL, is stored and comes back as it was", async () => {
    const threadId = freshThread();
    await store.save({
      threadId,
      ownerId: "\u0000server",
      messages: [],
      run: run("run_1", 1000),
    });

    expect((await store.load(threadId))?.ownerId).toBe("\u0000server");
  });

  test("a NUL in a message or an event is replaced, not a failed save", async () => {
    const threadId = freshThread();
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [{ id: "1", role: "tool", content: "binary\u0000output" }],
      run: run("run_1", 1000, "a\u0000b"),
    });

    const thread = await store.load(threadId);

    expect(thread?.messages[0]?.content).toBe("binary�output");
    expect(thread?.runs[0]?.events[0]?.delta).toBe("a�b");
  });

  test("the newest threads come first, and the list honours its limit", async () => {
    const a = freshThread();
    const b = freshThread();
    await store.save({
      threadId: a,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000),
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.save({
      threadId: b,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000),
    });

    const ids = await store.recentThreadIds(1000);

    expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
    expect(await store.recentThreadIds(1)).toEqual([ids[0]]);
  });

  test("deleting a thread deletes its runs with it", async () => {
    const threadId = freshThread();
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000),
    });

    await store.delete(threadId);

    expect(await store.load(threadId)).toBeUndefined();
    const left = await database
      .select()
      .from(sseThreadRuns)
      .where(eq(sseThreadRuns.threadId, threadId));
    expect(left).toHaveLength(0);
  });

  test("pruning deletes conversations not touched since the cutoff, with their runs, and keeps the rest", async () => {
    const old = freshThread();
    const recent = freshThread();
    await store.save({
      threadId: old,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000),
    });
    await store.save({
      threadId: recent,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000),
    });
    // The old one was last used two years ago.
    await database
      .update(sseThreads)
      .set({ updatedAt: new Date(Date.now() - 2 * 365 * 86_400_000) })
      .where(eq(sseThreads.threadId, old));

    const deleted = await store.pruneOlderThan(Date.now() - 365 * 86_400_000);

    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await store.load(old)).toBeUndefined();
    expect(
      await database
        .select()
        .from(sseThreadRuns)
        .where(eq(sseThreadRuns.threadId, old)),
    ).toHaveLength(0);
    expect((await store.load(recent))?.runs).toHaveLength(1);
  });

  test("a conversation that is still being used is never pruned, however old it started", async () => {
    const threadId = freshThread();
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [],
      run: run("run_1", 1000),
    });
    await database
      .update(sseThreads)
      .set({ updatedAt: new Date(Date.now() - 2 * 365 * 86_400_000) })
      .where(eq(sseThreads.threadId, threadId));
    // A new run today refreshes it.
    await store.save({
      threadId,
      ownerId: "user_a",
      messages: [],
      run: run("run_2", Date.now()),
    });

    await store.pruneOlderThan(Date.now() - 365 * 86_400_000);

    expect(await store.load(threadId)).toBeDefined();
  });

  test("a thread that was never saved reads as nothing", async () => {
    expect(await store.load(`thread_it_${randomUUID()}`)).toBeUndefined();
  });

  test("scrubForJson changes nothing else about a value", () => {
    const value = { a: [1, "x", null, true], b: { c: "d" } };
    expect(scrubForJson(value)).toEqual(value);
  });
});

class ScriptedAgent extends AbstractAgent {
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable((subscriber) => {
      const id = `assistant_${input.runId}`;
      const emit = (event: Record<string, unknown>) =>
        subscriber.next(event as unknown as BaseEvent);
      emit({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      });
      emit({
        type: EventType.TEXT_MESSAGE_START,
        messageId: id,
        role: "assistant",
      });
      emit({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: id,
        delta: "Saved to Postgres.",
      });
      emit({ type: EventType.TEXT_MESSAGE_END, messageId: id });
      emit({
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      });
      subscriber.complete();
    });
  }
}

const drain = (stream: Observable<BaseEvent>) =>
  new Promise<BaseEvent[]>((resolve, reject) => {
    const events: BaseEvent[] = [];
    stream.subscribe({
      next: (e) => events.push(e),
      error: reject,
      complete: () => resolve(events),
    });
  });

describe("the runner on Postgres, across a restart", () => {
  test("a conversation survives the runtime's store being emptied, as a new process would be", async () => {
    const threadId = freshThread();
    const owner = `user_${randomUUID()}`;
    const first = new PersistentAgentRunner(store, { log: () => undefined });
    const agent = new ScriptedAgent({ agentId: "bot_helper" });
    const messages = [
      { id: "u1", role: "user", content: "Will you remember this?" },
    ];
    agent.setMessages(messages as never);
    await drain(
      first.run({
        threadId,
        agent,
        ownerId: owner,
        input: {
          threadId,
          runId: "run_1",
          messages,
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        },
      } as never),
    );

    // The restart: nothing in memory, a new runner over the same database.
    ɵGLOBAL_STORE.clear();
    const second = new PersistentAgentRunner(store, { log: () => undefined });
    expect(second.listThreads({ ownerId: owner })).toHaveLength(0);
    expect(await second.preload(1000)).toBeGreaterThan(0);

    expect(second.listThreads({ ownerId: owner }).map((t) => t.id)).toContain(
      threadId,
    );
    expect(
      second
        .getThreadMessages(threadId, { ownerId: owner })
        .map((m) => m.content),
    ).toEqual(["Will you remember this?", "Saved to Postgres."]);
    const replayed = await drain(
      second.connect({
        threadId,
        ownerId: owner,
        input: {
          threadId,
          runId: "conn_1",
          messages: [],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        },
      } as never),
    );
    expect(
      replayed.some((e) => e.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toBe(true);
  });
});
