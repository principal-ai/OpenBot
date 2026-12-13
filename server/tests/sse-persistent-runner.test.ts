import { beforeEach, describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import type { TurnAdmission } from "@principal-ai/toolkit/ports";
import { createTurnRunner } from "@principal-ai/toolkit/run-turn";
import { Observable } from "rxjs";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createLocalIntelligence } from "../src/sse-local-intelligence";
import { PersistentAgentRunner } from "../src/sse-persistent-runner";
import type { PersistedThread, ThreadStore } from "../src/sse-thread-store";

/**
 * SSE mode's runner, restarted.
 *
 * A "restart" here empties the runtime's process-wide store, which is what a new process starts with,
 * and builds a second runner over the same saved conversations. The store is an in-memory fake, so
 * these tests cover what the runner does with it; `sse-thread-store.integration.test.ts` covers the
 * Postgres half.
 */

const OWNER = "user_owner";
const STRANGER = "user_stranger";
const AGENT_ID = "bot_helper";
let counter = 0;
const freshThread = () => `thread_persist_${Date.now()}_${counter++}`;

function memoryStore() {
  const rows = new Map<string, PersistedThread>();
  const order: string[] = [];
  const state = {
    failSave: false,
    failLoad: false,
    failList: false,
    saves: [] as string[],
    loads: 0,
    deleted: [] as string[],
  };
  const store: ThreadStore = {
    async save({ threadId, ownerId, messages, run }) {
      if (state.failSave) throw new Error("database down");
      state.saves.push(run.runId);
      const existing = rows.get(threadId);
      const runs = (existing?.runs ?? []).filter((r) => r.runId !== run.runId);
      runs.push(structuredClone(run));
      rows.set(threadId, {
        threadId,
        ownerId: existing?.ownerId ?? ownerId,
        messages: structuredClone(messages),
        runs,
      });
      order.splice(
        0,
        order.length,
        threadId,
        ...order.filter((id) => id !== threadId),
      );
    },
    async load(threadId) {
      state.loads += 1;
      if (state.failLoad) throw new Error("database down");
      const row = rows.get(threadId);
      return row ? structuredClone(row) : undefined;
    },
    async recentThreadIds(limit) {
      if (state.failList)
        throw new Error('relation "sse_threads" does not exist');
      return order.slice(0, limit);
    },
    async delete(threadId) {
      state.deleted.push(threadId);
      rows.delete(threadId);
    },
    async pruneOlderThan() {
      return 0;
    },
  };
  return { store, rows, state };
}

class ScriptedAgent extends AbstractAgent {
  calls = 0;
  seen: { id: string; role: string; content?: unknown }[] = [];
  constructor(private readonly reply = "Three things happened.") {
    super({ agentId: AGENT_ID });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.calls += 1;
    this.seen = input.messages as typeof this.seen;
    return new Observable((subscriber) => {
      const messageId = `assistant_${input.runId}`;
      const emit = (event: Record<string, unknown>) =>
        subscriber.next(event as unknown as BaseEvent);
      emit({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      });
      emit({
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: "assistant",
      });
      emit({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta: this.reply,
      });
      emit({ type: EventType.TEXT_MESSAGE_END, messageId });
      emit({
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      });
      subscriber.complete();
    });
  }
}

/** Drain a stream to its end, returning the events, or the error it ended with. */
function drain(stream: Observable<BaseEvent>) {
  return new Promise<{ events: BaseEvent[]; error?: unknown }>((resolve) => {
    const events: BaseEvent[] = [];
    stream.subscribe({
      next: (event) => events.push(event),
      error: (error) => resolve({ events, error }),
      complete: () => resolve({ events }),
    });
  });
}

const spoken = (events: BaseEvent[]) =>
  events
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((event) => (event as unknown as { delta: string }).delta)
    .join("");

let runCounter = 0;
function personRun(
  runner: PersistentAgentRunner,
  threadId: string,
  text: string,
  options: { ownerId?: string; agent?: ScriptedAgent } = {},
) {
  const agent = options.agent ?? new ScriptedAgent();
  const messages = [
    { id: `user_${runCounter++}`, role: "user", content: text },
  ];
  agent.setMessages(messages as never);
  return drain(
    runner.run({
      threadId,
      agent,
      ownerId: options.ownerId ?? OWNER,
      input: {
        threadId,
        runId: `run_${runCounter++}`,
        messages,
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      },
    } as never),
  );
}

const connect = (
  runner: PersistentAgentRunner,
  threadId: string,
  ownerId = OWNER,
) =>
  drain(
    runner.connect({
      threadId,
      ownerId,
      input: {
        threadId,
        runId: `conn_${runCounter++}`,
        messages: [],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      },
    } as never),
  );

/** A process restart: the runtime's store starts empty, and a new runner is built over the saved rows. */
function restart(
  store: ThreadStore,
  log?: (event: Record<string, unknown>) => void,
) {
  ɵGLOBAL_STORE.clear();
  return new PersistentAgentRunner(store, { log: log ?? (() => undefined) });
}

beforeEach(() => ɵGLOBAL_STORE.clear());

describe("saving", () => {
  test("a finished run is saved with its owner, its events and the conversation", async () => {
    const { store, rows } = memoryStore();
    const runner = restart(store);
    const threadId = freshThread();

    await personRun(runner, threadId, "What did we decide on Tuesday?");

    const saved = rows.get(threadId);
    expect(saved?.ownerId).toBe(OWNER);
    expect(saved?.runs).toHaveLength(1);
    expect(saved?.messages.map((message) => message.content)).toContain(
      "What did we decide on Tuesday?",
    );
    expect(saved?.messages.map((message) => message.content)).toContain(
      "Three things happened.",
    );
  });

  test("each run is written once, however many runs a conversation has", async () => {
    const { store, state } = memoryStore();
    const runner = restart(store);
    const threadId = freshThread();

    await personRun(runner, threadId, "First.");
    await personRun(runner, threadId, "Second.");
    await personRun(runner, threadId, "Third.");

    expect(state.saves).toHaveLength(3);
    expect(new Set(state.saves).size).toBe(3);
  });

  test("a save that fails does not fail the run, and says so", async () => {
    const { store, state } = memoryStore();
    state.failSave = true;
    const reported: Record<string, unknown>[] = [];
    const runner = restart(store, (event) => reported.push(event));

    const { events, error } = await personRun(runner, freshThread(), "Hello.");

    expect(error).toBeUndefined();
    expect(spoken(events)).toBe("Three things happened.");
    expect(reported.map((event) => event.type)).toContain(
      "sse-thread-save-failed",
    );
  });
});

describe("after a restart", () => {
  test("opening the conversation replays what was said", async () => {
    const { store } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "Hello.");

    const runner = restart(store);
    const { events } = await connect(runner, threadId);

    expect(spoken(events)).toBe("Three things happened.");
  });

  test("the conversation can be continued, and the owner is the same person", async () => {
    const { store, rows } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "Hello.");

    const runner = restart(store);
    const { events, error } = await personRun(runner, threadId, "And again.");

    expect(error).toBeUndefined();
    expect(spoken(events)).toBe("Three things happened.");
    expect(rows.get(threadId)?.runs).toHaveLength(2);
    expect(rows.get(threadId)?.ownerId).toBe(OWNER);
  });

  test("somebody else cannot open or continue it", async () => {
    const { store } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "A private question.");

    const runner = restart(store);
    const opened = await connect(runner, threadId, STRANGER);
    const continued = await personRun(runner, threadId, "Let me in.", {
      ownerId: STRANGER,
    });

    expect(spoken(opened.events)).toBe("");
    expect(continued.error).toBeDefined();
    expect((continued.error as { code?: string }).code).toBe(
      "THREAD_ACCESS_DENIED",
    );
  });

  test("a stranger who asks before anyone has opened the thread still cannot take it", async () => {
    const { store } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "A private question.");

    const runner = restart(store);
    // The first thing the new process sees is the stranger, not the owner.
    const continued = await personRun(runner, threadId, "Mine now.", {
      ownerId: STRANGER,
    });

    expect((continued.error as { code?: string }).code).toBe(
      "THREAD_ACCESS_DENIED",
    );
    expect(
      (await connect(runner, threadId, OWNER)).events.length,
    ).toBeGreaterThan(0);
  });

  test("a conversation that cannot be read is treated as new, and the run still happens", async () => {
    const { store, state } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "Hello.");
    state.failLoad = true;
    const reported: Record<string, unknown>[] = [];

    const runner = restart(store, (event) => reported.push(event));
    const { events, error } = await personRun(runner, threadId, "Again.");

    expect(error).toBeUndefined();
    expect(spoken(events)).toBe("Three things happened.");
    expect(reported.map((event) => event.type)).toContain(
      "sse-thread-load-failed",
    );
  });

  test("opening the same conversation several times at once reads it once", async () => {
    const { store, state } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "Hello.");
    state.loads = 0;

    const runner = restart(store);
    await Promise.all([
      runner.ensureLoaded(threadId),
      runner.ensureLoaded(threadId),
      runner.ensureLoaded(threadId),
    ]);
    await runner.ensureLoaded(threadId);

    expect(state.loads).toBe(1);
  });

  test("preloading brings recent conversations into the synchronous list", async () => {
    const { store } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "Hello.");

    const runner = restart(store);
    expect(runner.listThreads({ ownerId: OWNER })).toHaveLength(0);
    expect(await runner.preload()).toBeGreaterThan(0);

    expect(
      runner.listThreads({ ownerId: OWNER }).map((thread) => thread.id),
    ).toContain(threadId);
    expect(
      runner.getThreadMessages(threadId, { ownerId: OWNER }).length,
    ).toBeGreaterThan(0);
  });

  test("a preload that fails leaves the server starting empty rather than not starting", async () => {
    const { store, state } = memoryStore();
    state.failList = true;
    const reported: Record<string, unknown>[] = [];
    const runner = restart(store, (event) => reported.push(event));

    expect(await runner.preload()).toBe(0);
    expect(reported.map((event) => event.type)).toContain(
      "sse-threads-preload-failed",
    );
  });

  test("clearing a person's threads deletes what was saved", async () => {
    const { store, rows, state } = memoryStore();
    const runner = restart(store);
    const threadId = freshThread();
    await personRun(runner, threadId, "Hello.");

    runner.clearThreads({ ownerId: OWNER });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(state.deleted).toContain(threadId);
    expect(rows.has(threadId)).toBe(false);
  });
});

describe("a routine's headless turn after a restart", () => {
  test("sees the conversation the person had before it", async () => {
    const { store } = memoryStore();
    const threadId = freshThread();
    await personRun(restart(store), threadId, "What did we decide on Tuesday?");

    const runner = restart(store);
    const agent = new ScriptedAgent();
    const runTurn = createTurnRunner({
      admission: serverTurnAdmission as TurnAdmission,
      intelligence: createLocalIntelligence(() => runner) as never,
      runner: {
        run: (request: unknown) => runner.run(request as never) as never,
        stop: (request: unknown) => runner.stop(request as never),
      } as never,
      buildAgentFor: async () => agent,
    });

    await runTurn({
      ownerUserId: OWNER,
      routineId: "routine_standup",
      agentId: AGENT_ID,
      threadId,
      instruction: "Post the standup summary.",
    });

    const said = agent.seen.map((message) => message.content);
    expect(said).toContain("What did we decide on Tuesday?");
    expect(said).toContain("Three things happened.");
  });
});
