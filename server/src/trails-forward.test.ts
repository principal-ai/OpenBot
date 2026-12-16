import { expect, test } from "bun:test";
import type { AuditTapEvent } from "./audit";
import { createTrailsForwarder, trailsForwardOptions } from "./trails-forward";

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
