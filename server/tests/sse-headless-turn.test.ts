import { describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { InMemoryAgentRunner } from "@copilotkit/runtime/v2";
import type { TurnAdmission } from "@principal-ai/toolkit/ports";
import { createTurnRunner } from "@principal-ai/toolkit/run-turn";
import { Observable } from "rxjs";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createLocalIntelligence } from "../src/sse-local-intelligence";

/**
 * A headless turn in SSE mode, with the runtime's own in-memory runner instead of a stub.
 *
 * `routine-run-turn.test.ts` fakes the runner, so it cannot see what the real one does with a turn: who
 * it says owns the thread, and whether the person it belongs to can still reach it. These tests use the
 * real `InMemoryAgentRunner` and the same local stand-in `index.ts` wires in SSE mode.
 */

const OWNER = "user_owner";
const AGENT_ID = "bot_helper";
let counter = 0;
const freshThread = () => `thread_sse_${Date.now()}_${counter++}`;

/** A Bot that answers without a model: it emits the events a real one would. */
class ScriptedAgent extends AbstractAgent {
  calls = 0;
  /** The messages the Bot was handed on its latest run. */
  seen: { id: string; role: string; content?: unknown }[] = [];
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
        delta: "Three things happened.",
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

function harness() {
  const runner = new InMemoryAgentRunner();
  const agent = new ScriptedAgent({ agentId: AGENT_ID });
  const runTurn = createTurnRunner({
    admission: serverTurnAdmission as TurnAdmission,
    intelligence: createLocalIntelligence(() => runner) as never,
    // The same seam index.ts uses in SSE mode.
    runner: {
      run: (request: unknown) => runner.run(request as never) as never,
      stop: (request: unknown) => runner.stop(request as never),
    } as never,
    buildAgentFor: async () => agent,
  });
  const turn = (threadId: string) =>
    runTurn({
      ownerUserId: OWNER,
      routineId: "routine_standup",
      agentId: AGENT_ID,
      threadId,
      instruction: "Post the standup summary.",
    });
  return { runner, agent, turn };
}

/** What a person's browser does: run a Bot on a thread as themselves. */
function personRuns(
  runner: InMemoryAgentRunner,
  threadId: string,
  agent: AbstractAgent,
) {
  const messages = [
    {
      id: `user_${counter++}`,
      role: "user",
      content: "What did we decide on Tuesday?",
    },
  ];
  // The runtime's run handler loads the request's messages onto the agent before running it.
  agent.setMessages(messages as never);
  return new Promise<void>((resolve, reject) => {
    runner
      .run({
        threadId,
        agent,
        ownerId: OWNER,
        input: {
          threadId,
          runId: `run_person_${counter++}`,
          messages,
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .subscribe({ error: reject, complete: resolve });
  });
}

describe("a routine's headless turn in SSE mode", () => {
  test("reaches the Bot and returns its answer on a thread nobody has used", async () => {
    const { agent, turn } = harness();

    const result = await turn(freshThread());

    expect(agent.calls).toBe(1);
    expect(result).toEqual({ replyText: "Three things happened." });
  });

  test("runs on a thread the person already talked in", async () => {
    const { runner, agent, turn } = harness();
    const threadId = freshThread();
    await personRuns(
      runner,
      threadId,
      new ScriptedAgent({ agentId: AGENT_ID }),
    );

    const result = await turn(threadId);

    expect(agent.calls).toBe(1);
    expect(result).toEqual({ replyText: "Three things happened." });
  });

  test("the Bot is handed what the person already said in that conversation", async () => {
    const { runner, agent, turn } = harness();
    const threadId = freshThread();
    await personRuns(
      runner,
      threadId,
      new ScriptedAgent({ agentId: AGENT_ID }),
    );

    await turn(threadId);

    const said = agent.seen.map((message) => message.content);
    expect(said).toContain("What did we decide on Tuesday?");
    expect(said).toContain("Three things happened.");
  });

  test("a later firing sees the earlier firing's answer", async () => {
    const { agent, turn } = harness();
    const threadId = freshThread();

    await turn(threadId);
    await turn(threadId);

    expect(
      agent.seen.filter(
        (message) => message.content === "Three things happened.",
      ),
    ).toHaveLength(1);
    expect(agent.seen.length).toBeGreaterThan(1);
  });

  test("leaves the thread the person's, so they can still open it afterwards", async () => {
    const { runner, turn } = harness();
    const threadId = freshThread();

    await turn(threadId);

    expect(await runner.isThreadAccessible(threadId, { ownerId: OWNER })).toBe(
      true,
    );
  });
});
