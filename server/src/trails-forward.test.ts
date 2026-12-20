import { expect, test } from "bun:test";
import type { AuditTapEvent } from "./audit";
import {
  createTrailsEventForwarder,
  createTrailsForwarder,
  jobLabel,
  type ForwardedRunEvent,
  type RunEvent,
  trailsForwardOptions,
  trailsForwardsEvents,
} from "./trails-forward";

const action = (
  over: Partial<AuditTapEvent> & { payload: Record<string, unknown> },
): AuditTapEvent => ({
  eventType: "computer.action_allowed",
  targetType: "computer",
  initiatorKind: "bot",
  initiatorId: null,
  ...over,
});

test("it is off unless a Bot is named and the site and token are set", () => {
  expect(trailsForwardOptions({})).toBeNull();
  expect(
    trailsForwardOptions({
      TRAILS_FORWARD_BOTS: "agent_1",
      TRAILS_INGEST_TOKEN: "t",
    }),
  ).toBeNull();
  expect(
    trailsForwardOptions({
      TRAILS_FORWARD_BOTS: " ",
      TRAILS_INGEST_TOKEN: "t",
      TRAILS_MCP_URL: "https://trails.test/mcp",
    }),
  ).toBeNull();
  expect(
    trailsForwardOptions({
      TRAILS_FORWARD_BOTS: "agent_1, agent_2",
      TRAILS_INGEST_TOKEN: " t ",
      TRAILS_MCP_URL: "https://trails.test/mcp",
    }),
  ).toEqual({
    site: "https://trails.test",
    token: "t",
    bots: ["agent_1", "agent_2"],
  });
});

test("only a named Bot's allowed commands are sent, in order, with the run and the token", async () => {
  const requests: {
    url: string;
    authorization: string | null;
    body: unknown;
  }[] = [];
  const forwarder = createTrailsForwarder({
    site: "https://trails.test",
    token: "secret",
    bots: ["agent_builder"],
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({
        url,
        authorization: new Headers(init.headers).get("authorization"),
        body: JSON.parse(String(init.body)),
      });
      return Response.json({ ok: true });
    }) as unknown as typeof fetch,
  });
  forwarder.tap(
    action({
      runId: "run-1",
      payload: { bot: "agent_builder", command: "ls pi/packages" },
    }),
  );
  // Another Bot, a refused command, an action with no command and another kind of row are not sent.
  forwarder.tap(
    action({ payload: { bot: "agent_other", command: "cat ~/notes.txt" } }),
  );
  forwarder.tap(
    action({
      eventType: "computer.action_refused",
      payload: { bot: "agent_builder", command: "rm -rf /" },
    }),
  );
  forwarder.tap(
    action({ payload: { bot: "agent_builder", page: "https://example.com" } }),
  );
  forwarder.tap(
    action({
      eventType: "mcp.call_succeeded",
      payload: { bot: "agent_builder", command: "x" },
    }),
  );
  forwarder.tap(
    action({ payload: { bot: "agent_builder", command: "cat pi/README.md" } }),
  );
  await forwarder.flush();

  expect(requests).toEqual([
    {
      url: "https://trails.test/api/research/commands",
      authorization: "Bearer secret",
      body: {
        commands: [
          { command: "ls pi/packages", shell: "agent_builder", run: "run-1" },
          { command: "cat pi/README.md", shell: "agent_builder" },
        ],
      },
    },
  ]);
});

test("a site that fails is reported and does not stop later commands", async () => {
  const errors: unknown[] = [];
  let calls = 0;
  const forwarder = createTrailsForwarder({
    site: "https://trails.test",
    token: "secret",
    bots: ["agent_builder"],
    onError: (error) => errors.push(error),
    fetch: (async () => {
      calls += 1;
      if (calls === 1) throw new Error("down");
      return calls === 2
        ? new Response("no", { status: 503 })
        : Response.json({ ok: true });
    }) as unknown as typeof fetch,
  });
  for (const command of ["ls a", "ls b", "ls c"]) {
    forwarder.tap(action({ payload: { bot: "agent_builder", command } }));
    await forwarder.flush();
  }
  expect(calls).toBe(3);
  expect(errors.map((error) => (error as Error).message)).toEqual([
    "down",
    "The trails site answered 503.",
  ]);
});

test("a command that arrives while a request is being sent is sent after it, and so are later ones", async () => {
  const sent: string[][] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const forwarder = createTrailsForwarder({
    site: "https://trails.test",
    token: "secret",
    bots: ["agent_builder"],
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        commands: { command: string }[];
      };
      sent.push(body.commands.map((each) => each.command));
      // Only the first request is slow.
      if (sent.length === 1) await held;
      return Response.json({ ok: true });
    }) as unknown as typeof fetch,
  });
  const run = (command: string) =>
    forwarder.tap(action({ payload: { bot: "agent_builder", command } }));

  run("ls a");
  const first = forwarder.flush();
  await Promise.resolve();
  run("ls b");
  release();
  await first;
  run("ls c");
  const finished = await Promise.race([
    forwarder.flush().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
  ]);

  expect(finished).toBe(true);
  expect(sent).toEqual([["ls a"], ["ls b"], ["ls c"]]);
});

const TURN = { agentId: "agent_builder", threadId: "thread_1", runId: "run_1" };

function eventForwarder() {
  const sent: ForwardedRunEvent[] = [];
  const urls: string[] = [];
  const forwarder = createTrailsEventForwarder({
    site: "https://trails.test",
    token: "secret",
    bots: ["agent_builder"],
    fetch: (async (url: string, init: RequestInit) => {
      urls.push(url);
      sent.push(...JSON.parse(String(init.body)).events);
      return Response.json({ ok: true });
    }) as unknown as typeof fetch,
  });
  return { forwarder, sent, urls };
}

test("events are sent only when asked for", () => {
  expect(trailsForwardsEvents({})).toBe(false);
  expect(trailsForwardsEvents({ TRAILS_FORWARD_EVENTS: "off" })).toBe(false);
  expect(trailsForwardsEvents({ TRAILS_FORWARD_EVENTS: " On " })).toBe(true);
});

test("a search streamed in pieces is sent whole once it ends, then what it found", async () => {
  const { forwarder, sent, urls } = eventForwarder();
  const hear = (event: RunEvent) => forwarder.hear(event, TURN);
  hear({
    type: "TOOL_CALL_START",
    toolCallId: "c1",
    toolCallName: "computer_run_command",
    timestamp: 10,
  });
  hear({
    type: "TOOL_CALL_ARGS",
    toolCallId: "c1",
    delta: '{"command":"rg -n ',
  });
  hear({ type: "TOOL_CALL_ARGS", toolCallId: "c1", delta: 'main src"}' });
  await forwarder.flush();
  expect(sent).toEqual([]);

  hear({ type: "TOOL_CALL_END", toolCallId: "c1", timestamp: 20 });
  hear({
    type: "TOOL_CALL_RESULT",
    toolCallId: "c1",
    messageId: "m9",
    content: "src/index.ts:1:main",
    timestamp: 30,
  });
  await forwarder.flush();

  expect(urls).toEqual(["https://trails.test/api/research/events"]);
  expect(sent).toEqual([
    {
      bot: "agent_builder",
      thread: "thread_1",
      run: "run_1",
      at: 10,
      event: {
        type: "TOOL_CALL_START",
        toolCallId: "c1",
        toolCallName: "computer_run_command",
      },
    },
    {
      bot: "agent_builder",
      thread: "thread_1",
      run: "run_1",
      at: 20,
      event: {
        type: "TOOL_CALL_ARGS",
        toolCallId: "c1",
        delta: '{"command":"rg -n main src"}',
      },
    },
    {
      bot: "agent_builder",
      thread: "thread_1",
      run: "run_1",
      at: 20,
      event: { type: "TOOL_CALL_END", toolCallId: "c1" },
    },
    {
      bot: "agent_builder",
      thread: "thread_1",
      run: "run_1",
      at: 30,
      event: {
        type: "TOOL_CALL_RESULT",
        toolCallId: "c1",
        messageId: "m9",
        content: "src/index.ts:1:main",
      },
    },
  ]);
});

test("a credential split across two pieces is still scrubbed, and a long value is cut and stays JSON", async () => {
  const { forwarder, sent } = eventForwarder();
  const hear = (event: RunEvent) => forwarder.hear(event, TURN);
  hear({
    type: "TOOL_CALL_START",
    toolCallId: "c2",
    toolCallName: "computer_run_command",
  });
  hear({
    type: "TOOL_CALL_ARGS",
    toolCallId: "c2",
    delta: '{"command":"grep -r x . ; curl https://user:hun',
  });
  hear({
    type: "TOOL_CALL_ARGS",
    toolCallId: "c2",
    delta: 'ter2@example.test/x"}',
  });
  hear({ type: "TOOL_CALL_END", toolCallId: "c2" });
  hear({
    type: "TOOL_CALL_RESULT",
    toolCallId: "c2",
    content: JSON.stringify({ text: "x".repeat(9000), ok: true }),
  });
  await forwarder.flush();

  const args = sent.find((item) => item.event.type === "TOOL_CALL_ARGS")?.event
    .delta as string;
  expect(args).not.toContain("hunter2");
  expect(JSON.parse(args).command).toContain("example.test/x");
  const result = JSON.parse(sent.at(-1)?.event.content as string);
  expect(result.ok).toBe(true);
  expect(result.text.length).toBeLessThan(4100);
  expect(result.text.endsWith("[cut]")).toBe(true);
});

test("what the Bot said, what a file was given and what other tools returned never leave", async () => {
  const { forwarder, sent } = eventForwarder();
  const hear = (event: RunEvent) => forwarder.hear(event, TURN);
  hear({
    type: "RUN_STARTED",
    threadId: "thread_1",
    runId: "run_1",
    input: { messages: [{ content: "private" }] },
    timestamp: 1,
  });
  hear({ type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" });
  hear({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "private" });
  hear({ type: "TEXT_MESSAGE_END", messageId: "m1" });
  hear({ type: "REASONING_MESSAGE_START", messageId: "r1" });
  hear({
    type: "REASONING_MESSAGE_CONTENT",
    messageId: "r1",
    delta: "private",
  });
  hear({ type: "REASONING_MESSAGE_END", messageId: "r1" });
  hear({
    type: "TOOL_CALL_START",
    toolCallId: "w",
    toolCallName: "computer_write_file",
  });
  hear({
    type: "TOOL_CALL_ARGS",
    toolCallId: "w",
    delta: JSON.stringify({ path: "/workspace/a.ts", content: "private" }),
  });
  hear({ type: "TOOL_CALL_END", toolCallId: "w" });
  hear({ type: "TOOL_CALL_RESULT", toolCallId: "w", content: "private" });
  hear({
    type: "TOOL_CALL_START",
    toolCallId: "c",
    toolCallName: "computer_run_command",
  });
  hear({
    type: "TOOL_CALL_ARGS",
    toolCallId: "c",
    delta: JSON.stringify({ command: "cat /workspace/a.ts" }),
  });
  hear({ type: "TOOL_CALL_END", toolCallId: "c" });
  hear({ type: "TOOL_CALL_RESULT", toolCallId: "c", content: "private" });
  hear({ type: "MESSAGES_SNAPSHOT", messages: [{ content: "private" }] });
  hear({ type: "STATE_SNAPSHOT", snapshot: { secret: "private" } });
  hear({ type: "RUN_ERROR", message: "private", code: "boom" });
  hear({
    type: "RUN_FINISHED",
    threadId: "thread_1",
    runId: "run_1",
    result: "private",
    timestamp: 4,
  });
  await forwarder.flush();

  expect(sent.map((item) => item.event)).toEqual([
    { type: "RUN_STARTED", threadId: "thread_1", runId: "run_1" },
    {
      type: "TOOL_CALL_START",
      toolCallId: "w",
      toolCallName: "computer_write_file",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "w",
      delta: '{"path":"/workspace/a.ts"}',
    },
    { type: "TOOL_CALL_END", toolCallId: "w" },
    {
      type: "TOOL_CALL_START",
      toolCallId: "c",
      toolCallName: "computer_run_command",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "c",
      delta: '{"command":"cat /workspace/a.ts"}',
    },
    { type: "TOOL_CALL_END", toolCallId: "c" },
    { type: "RUN_ERROR", code: "boom" },
    { type: "RUN_FINISHED", threadId: "thread_1", runId: "run_1" },
  ]);
  expect(JSON.stringify(sent)).not.toContain("private");
});

test("a Bot that is not named is never heard", async () => {
  const { forwarder, sent, urls } = eventForwarder();
  forwarder.hear({ type: "RUN_STARTED" }, { ...TURN, agentId: "agent_other" });
  await forwarder.flush();
  expect(sent).toEqual([]);
  expect(urls).toEqual([]);
});

test("the pieces of one tool call are never sent in two requests", async () => {
  const batches: number[] = [];
  const kinds: string[][] = [];
  const forwarder = createTrailsEventForwarder({
    site: "https://trails.test",
    token: "secret",
    bots: ["agent_builder"],
    fetch: (async (_url: string, init: RequestInit) => {
      const events = JSON.parse(String(init.body))
        .events as ForwardedRunEvent[];
      batches.push(events.length);
      kinds.push(events.map((item) => item.event.type));
      return Response.json({ ok: true });
    }) as unknown as typeof fetch,
  });
  // Forty-nine single events, then a call of three: the batch of fifty must not cut the call.
  for (let n = 0; n < 49; n++)
    forwarder.hear({ type: "STEP_STARTED", stepName: `s${n}` }, TURN);
  forwarder.hear(
    { type: "TOOL_CALL_START", toolCallId: "c", toolCallName: "bash" },
    TURN,
  );
  forwarder.hear(
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "c",
      delta: JSON.stringify({ path: "a.ts" }),
    },
    TURN,
  );
  forwarder.hear({ type: "TOOL_CALL_END", toolCallId: "c" }, TURN);
  await forwarder.flush();

  expect(batches.reduce((sum, size) => sum + size, 0)).toBe(52);
  const withCall = kinds.filter((batch) =>
    batch.some((type) => type.startsWith("TOOL_CALL")),
  );
  expect(withCall).toHaveLength(1);
  expect(withCall[0].slice(-3)).toEqual([
    "TOOL_CALL_START",
    "TOOL_CALL_ARGS",
    "TOOL_CALL_END",
  ]);
});

test("a run's start says what its routine is called, and nothing else does", async () => {
  const { forwarder, sent } = eventForwarder();
  const turn = { ...TURN, label: "Trails for vercel/next.js" };
  forwarder.hear({ type: "RUN_STARTED" }, turn);
  forwarder.hear({ type: "RUN_FINISHED" }, turn);
  forwarder.hear({ type: "RUN_STARTED" }, TURN);
  await forwarder.flush();
  expect(sent.map((item) => [item.event.type, item.title])).toEqual([
    ["RUN_STARTED", "Trails for vercel/next.js"],
    ["RUN_FINISHED", undefined],
    ["RUN_STARTED", undefined],
  ]);
});

test("a message that opens as a job does is called that job, and any other has no title", () => {
  expect(jobLabel("Outline what is wanted. Read your instructions and do the set up.")).toBe("Outline what is wanted");
  expect(jobLabel("  A first trail for an area. Read your instructions.")).toBe("A first trail for an area");
  expect(jobLabel("Outline what is wanted by my manager")).toBeUndefined();
  expect(jobLabel("What did you do yesterday?")).toBeUndefined();
});
