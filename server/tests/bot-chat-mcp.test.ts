import { expect, test } from "bun:test";
import { createBotChat, replyTo, textOf } from "../scripts/bot-chat-mcp";
import { botChatTools } from "../src/mcp/tools";

/** A stand-in for the conversation routes that answers `running` a set number of times first. */
function openbot(options: { runningFor?: number; end?: string } = {}) {
  const calls: { method: string; path: string; auth: string | null }[] = [];
  let polls = 0;
  const fetch = async (url: string, init?: RequestInit) => {
    const path = url.replace(
      "https://bots.test/api/delivery/conversations",
      "",
    );
    const method = init?.method ?? "GET";
    calls.push({
      method,
      path,
      auth: new Headers(init?.headers).get("authorization"),
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status });
    if (method === "POST" && path === "")
      return json({ conversation: { id: "new", agentIds: ["bot-a"] } }, 201);
    if (method === "POST") return json({ queued: true, id: "m1" }, 202);
    if (path.endsWith("/messages/m1")) {
      polls += 1;
      return json({
        id: "m1",
        state:
          polls > (options.runningFor ?? 0)
            ? (options.end ?? "sent")
            : "running",
        error: options.end === "failed" ? "The model refused." : null,
      });
    }
    if (path.includes("/history"))
      return json({
        history: {
          messages: [
            { id: "old", role: "user", content: "earlier" },
            { id: "old-r", role: "assistant", content: "earlier reply" },
            { id: "delivery:m1", role: "user", content: "hello" },
            { id: "t", role: "tool", content: "ignored" },
            { id: "r", role: "assistant", content: [{ text: "hi there" }] },
          ],
        },
      });
    if (path === "")
      return json({
        conversations: [
          { id: "c1", name: "One", agentIds: ["bot-a"] },
          { id: "c2", name: "Two", agentIds: ["bot-b"] },
        ],
        nextCursor: null,
      });
    return json({ error: "No such thing." }, 404);
  };
  let clock = 0;
  const chat = createBotChat({
    url: "https://bots.test/",
    token: "obt_secret",
    fetch,
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  });
  return { chat, calls };
}

test("a message with no conversation starts one, waits, and returns only this turn's reply", async () => {
  const { chat, calls } = openbot({ runningFor: 2 });
  const result = await chat.sendMessage({
    bot: "bot-a",
    text: "hello",
    waitSeconds: 60,
  });
  expect(result).toEqual({
    conversation: "new",
    bot: "bot-a",
    message: "m1",
    state: "sent",
    reply: "hi there",
  });
  expect(calls[0]).toEqual({
    method: "POST",
    path: "",
    auth: "Bearer obt_secret",
  });
  expect(JSON.stringify(result)).not.toContain("obt_secret");
});

test("a turn that outlasts the wait says so, and a failed one says why", async () => {
  const slow = await openbot({ runningFor: 100 }).chat.sendMessage({
    bot: "bot-a",
    text: "hello",
    conversation: "c1",
    waitSeconds: 4,
  });
  expect(slow.state).toBe("running");
  expect("reply" in slow).toBe(false);

  const failed = await openbot({ end: "failed" }).chat.sendMessage({
    bot: "bot-a",
    text: "hello",
    conversation: "c1",
    waitSeconds: 4,
  });
  expect(failed).toMatchObject({
    state: "failed",
    error: "The model refused.",
  });
});

test("conversations are listed by Bot, and a refusal carries Principal AI's reason", async () => {
  const { chat } = openbot();
  expect(
    (await chat.listConversations("bot-b")).map((c) => c.conversation),
  ).toEqual(["c2"]);
  expect(await chat.readConversation("c1", "bot-a", 2)).toEqual([
    { role: "user", text: "hello" },
    { role: "assistant", text: "hi there" },
  ]);
  await expect(chat.messageStatus("c1", "bot-a", "nope")).rejects.toThrow(
    "Principal AI answered 404: No such thing.",
  );
});

test("a reply is read after the person's last message when the history carries no delivery id", () => {
  expect(
    replyTo(
      [
        { role: "assistant", content: "old" },
        { role: "user", content: "q" },
        { role: "assistant", content: "new" },
      ],
      "missing",
    ),
  ).toBe("new");
  expect(textOf(undefined)).toBe("");
});

test("a routine with no conversation starts one for the Bot, then is listed, paused and deleted there", async () => {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const path = url.replace(
      "https://bots.test/api/delivery/conversations",
      "",
    );
    const method = init?.method ?? "GET";
    calls.push({
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status });
    if (method === "POST" && path === "")
      return json({ conversation: { id: "new", agentIds: ["bot-a"] } }, 201);
    if (method === "POST") return json({ routine: { id: "r1" } }, 201);
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (method === "PUT") return json({ enabled: false });
    return json({ routines: [{ id: "r1" }] });
  };
  const chat = createBotChat({
    url: "https://bots.test/",
    token: "obt_x",
    fetch,
  });
  expect(
    await chat.createRoutine({
      bot: "bot-a",
      cron: "*/15 * * * *",
      instruction: "Do it.",
    }),
  ).toEqual({ conversation: "new", routine: { id: "r1" } });
  expect(calls[1]).toEqual({
    method: "POST",
    path: "/new/routines",
    body: { agentId: "bot-a", cron: "*/15 * * * *", instruction: "Do it." },
  });
  expect(await chat.listRoutines("new")).toEqual([{ id: "r1" }]);
  await chat.setRoutineEnabled("new", "r1", false);
  expect(calls[3]).toMatchObject({
    method: "PUT",
    path: "/new/routines/r1/enabled",
    body: { enabled: false },
  });
  expect(await chat.deleteRoutine("new", "r1")).toEqual({ deleted: "r1" });

  // The time limit goes with the routine when it is made, and to its own route afterwards.
  await chat.createRoutine({
    bot: "bot-a",
    cron: "*/15 * * * *",
    instruction: "Do it.",
    conversation: "new",
    maxMinutes: 10,
  });
  expect(calls.at(-1)).toEqual({
    method: "POST",
    path: "/new/routines",
    body: {
      agentId: "bot-a",
      cron: "*/15 * * * *",
      instruction: "Do it.",
      maxMinutes: 10,
    },
  });
  await chat.createRoutine({
    bot: "bot-a",
    cron: "*/15 * * * *",
    instruction: "Do it.",
    conversation: "new",
    freshContext: true,
  });
  expect(calls.at(-1)?.body).toEqual({
    agentId: "bot-a",
    cron: "*/15 * * * *",
    instruction: "Do it.",
    freshContext: true,
  });
  await chat.setRoutineFreshContext("new", "r1", true);
  expect(calls.at(-1)).toEqual({
    method: "PUT",
    path: "/new/routines/r1/fresh-context",
    body: { freshContext: true },
  });
  await chat.setRoutineTimeLimit("new", "r1", null);
  expect(calls.at(-1)).toEqual({
    method: "PUT",
    path: "/new/routines/r1/time-limit",
    body: { maxMinutes: null },
  });
});

test("a proposal goes to the proposals route, says it is waiting, and is read back by id", async () => {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      path: url.replace("https://bots.test/api/delivery", ""),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(
      JSON.stringify({ proposal: { id: "p1", status: "pending" } }),
      { status: 201 },
    );
  };
  const chat = createBotChat({
    url: "https://bots.test/",
    token: "obt_x",
    fetch,
  });
  const made = await chat.propose({
    kind: "bot",
    payload: { name: "Ask", roleDescription: "Answer." },
  });
  expect(made).toMatchObject({ id: "p1", status: "pending" });
  expect(String(made.note)).toContain("proposal_status");
  expect(calls[0]).toEqual({
    method: "POST",
    path: "/proposals",
    body: { kind: "bot", payload: { name: "Ask", roleDescription: "Answer." } },
  });
  expect(await chat.proposalStatus("p1")).toEqual({
    id: "p1",
    status: "pending",
  });
  expect(calls[1]).toMatchObject({ method: "GET", path: "/proposals/p1" });
});

test("set_bot_model sets the model by id at once, and the deployment's own as none", async () => {
  const tool = botChatTools().find((t) => t.name === "set_bot_model");
  const set: unknown[] = [];
  const chat = {
    setBotModel: async (bot: string, model: string | null) => {
      set.push({ bot, model });
      return { bot: { id: bot, model } };
    },
  };
  const run = (model: string) =>
    tool?.run(chat as never, { bot: "bot-a", model } as never);
  await run(" claude-haiku-5-5 ");
  await run("Default");
  expect(set).toEqual([
    { bot: "bot-a", model: "claude-haiku-5-5" },
    { bot: "bot-a", model: null },
  ]);
});

test("propose_bot_model asks for the model by id, and for the deployment's own as none", async () => {
  const tool = botChatTools().find((t) => t.name === "propose_bot_model");
  const asked: unknown[] = [];
  const chat = {
    propose: async (input: unknown) => {
      asked.push(input);
      return { id: "p1" };
    },
  };
  const run = (model: string) =>
    tool?.run(chat as never, { bot: "bot-a", model } as never);
  await run(" claude-haiku-5-5 ");
  await run("Default");
  expect(asked).toEqual([
    {
      kind: "bot_model",
      payload: { agentId: "bot-a", model: "claude-haiku-5-5" },
    },
    { kind: "bot_model", payload: { agentId: "bot-a", model: null } },
  ]);
});

test("propose_bot_browser asks to take a Bot's browser away, or to give it back, and takes no other word for it", async () => {
  const tool = botChatTools().find((t) => t.name === "propose_bot_browser");
  const asked: unknown[] = [];
  const chat = {
    propose: async (input: unknown) => {
      asked.push(input);
      return { id: "p1" };
    },
  };
  for (const browser of [false, true])
    await tool?.run(chat as never, { bot: "bot-a", browser } as never);
  expect(asked).toEqual([
    { kind: "bot_browser", payload: { agentId: "bot-a", browser: false } },
    { kind: "bot_browser", payload: { agentId: "bot-a", browser: true } },
  ]);
  expect(tool?.input.safeParse({ bot: "bot-a", browser: "off" }).success).toBe(
    false,
  );
  expect(tool?.input.safeParse({ bot: "bot-a" }).success).toBe(false);
});

test("propose_bot_isolated asks for a computer of its own, or to take it away, and takes no other word for it", async () => {
  const tool = botChatTools().find((t) => t.name === "propose_bot_isolated");
  const asked: unknown[] = [];
  const chat = {
    propose: async (input: unknown) => {
      asked.push(input);
      return { id: "p1" };
    },
  };
  for (const isolated of [true, false])
    await tool?.run(chat as never, { bot: "bot-a", isolated } as never);
  expect(asked).toEqual([
    { kind: "bot_isolated", payload: { agentId: "bot-a", isolated: true } },
    { kind: "bot_isolated", payload: { agentId: "bot-a", isolated: false } },
  ]);
  expect(tool?.input.safeParse({ bot: "bot-a", isolated: "yes" }).success).toBe(
    false,
  );
  expect(tool?.input.safeParse({ bot: "bot-a" }).success).toBe(false);
});
