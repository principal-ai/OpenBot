import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { apiTokens, tokenProposals } from "../src/db/schema/api-tokens";
import { users } from "../src/db/schema/core";
import { oauthClients } from "../src/db/schema/oauth";
import {
  createApiTokenStore,
  LIVE_TOKENS_PER_PERSON,
} from "../src/delivery/api-tokens";
import {
  applyMachineAccount,
  MACHINE_ACCOUNT_EMAIL,
  machineAccountFrom,
} from "../src/delivery/machine-account";
import {
  createProposalStore,
  PENDING_PER_PERSON,
} from "../src/delivery/proposals";
import { createDeliveryRoutes } from "../src/delivery/routes";
import { createMcpHandler } from "../src/mcp/handler";
import { createOAuthStore } from "../src/oauth/store";
import {
  RoutineNotFoundError,
  RoutineRefusedError,
} from "../src/routines/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `api-tokens-${randomUUID()}`;
const owner = `${prefix}-owner`;
const other = `${prefix}-other`;
let clock = new Date("2026-12-01T00:00:00Z");
const store = createApiTokenStore(database, { now: () => clock });

beforeAll(async () => {
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: other, email: `${other}@example.test` },
  ]);
});
const reviewOauth = createOAuthStore(database, store);
const REVIEW_MESSAGES = 2;
const reviewClients: string[] = [];
const machineUsers: string[] = [];

afterAll(async () => {
  if (reviewClients.length)
    await database
      .delete(oauthClients)
      .where(inArray(oauthClients.id, reviewClients));
  await database
    .delete(users)
    .where(inArray(users.id, [owner, other, ...machineUsers]));
  await database.$client.close();
});

/** The routes over the real token store, with everything else a fake that records what it was asked. */
function fixture(
  options: {
    revoked?: boolean;
    signedIn?: string;
    /** The person's principal Bot, for the tests that give them one. */
    principal?: string;
    /** Every Bot the person can talk to right now, for a token made for all of them. */
    everyBot?: string[];
    /** Whether the deployment can give a Bot a computer of its own. Absent: it never said. */
    canIsolate?: boolean;
  } = {},
) {
  const sent: { agentId: string; text: string }[] = [];
  const deleted: string[] = [];
  const modelsSet: {
    owner: string;
    agentId: string;
    model: string | null;
  }[] = [];
  /** A routine store that keeps its rows in memory and refuses what the real one would. */
  const rows: Record<string, unknown>[] = [];
  const routines = {
    create: async (input: Record<string, unknown>) => {
      if (input.cron === "* * * * *")
        throw new RoutineRefusedError("Routines run at most every 15 minutes.");
      const row = {
        id: `r${rows.length + 1}`,
        agentId: input.agentId,
        channelId: input.channelId,
        instruction: input.instruction,
        title: input.title ?? null,
        schedule: String(input.cron),
        timezone: input.timezone ?? "UTC",
        enabled: true,
        maxMinutes: input.maxMinutes ?? null,
        freshContext: input.freshContext === true,
        nextRunAt: new Date("2026-12-01T00:15:00Z"),
        lastRun: null,
        ownerUserId: input.ownerUserId,
      };
      rows.push(row);
      return row;
    },
    listFor: async (ownerUserId: string) =>
      rows.filter((row) => row.ownerUserId === ownerUserId),
    setEnabled: async (_owner: string, id: string, enabled: boolean) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw new RoutineNotFoundError();
      row.enabled = enabled;
    },
    update: async (
      _owner: string,
      id: string,
      patch: Record<string, unknown>,
    ) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw new RoutineNotFoundError();
      Object.assign(row, patch);
      return row;
    },
    remove: async (_owner: string, id: string) => {
      const at = rows.findIndex((candidate) => candidate.id === id);
      if (at < 0) throw new RoutineNotFoundError();
      rows.splice(at, 1);
    },
  };
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    if (!options.signedIn)
      return context.json({ error: "Authentication required." }, 401);
    context.set("actor", {
      id: options.signedIn,
      email: `${options.signedIn}@example.test`,
      role: "user",
    });
    await next();
  };
  // Mounted where the app mounts them: the guard reads the whole path.
  const routes = new Hono().route(
    "/api/delivery",
    createDeliveryRoutes({
      requireUser,
      store: {
        inbox: async (id: string) =>
          id === "m1"
            ? {
                id,
                ownerUserId: owner,
                channelId: "ch",
                agentId: "bot-a",
                state: "sent",
                error: null,
              }
            : null,
      } as never,
      router: {
        receiveNative: async (scope, text) => {
          sent.push({ agentId: scope.agentId, text });
          return { queued: true, id: "m1" };
        },
      },
      scopeFor: async (ownerUserId, channelId, agentId) =>
        // "new" is the conversation `startConversation` makes below.
        ownerUserId === owner && (channelId === "ch" || channelId === "new")
          ? { ownerUserId, channelId, agentId, threadId: "t" }
          : null,
      listConversations: async () => ({
        channels: [
          { id: "ch", agentIds: ["bot-a", "bot-b"] },
          { id: "ch-b", agentIds: ["bot-b"] },
        ],
        nextCursor: null,
      }),
      history: async () => ({
        messages: [{ role: "assistant", content: "hi" }],
      }),
      deleteConversation: async (ownerUserId, channelId, reach) => {
        const agentIds = { ch: ["bot-a", "bot-b"], "ch-b": ["bot-b"] }[
          channelId
        ];
        if (ownerUserId !== owner || !agentIds) return false;
        if (reach && !agentIds.some((id) => reach.includes(id))) return false;
        deleted.push(channelId);
        return true;
      },
      apiTokens: {
        store,
        routines: routines as never,
        proposals: createProposalStore(database),
        person: async (userId) => ({
          id: userId,
          email: `${userId}@example.test`,
          name: null,
          image: null,
          role: "user",
          revoked: options.revoked ?? false,
        }),
        reachesBot: async (_owner, agentId) => agentId.startsWith("bot-"),
        // "bot-gone" is one the person could talk to when the token was made and no longer can.
        bot: async (_owner, agentId) =>
          agentId.startsWith("bot-") && agentId !== "bot-gone"
            ? {
                id: agentId,
                name: `Name of ${agentId}`,
                title: "Helper",
                // Bots named for it say their model: one of its own, and one on the default.
                ...(agentId === "bot-own-model"
                  ? { model: "claude-haiku-5-5" }
                  : agentId === "bot-default-model"
                    ? { model: null }
                    : {}),
              }
            : null,
        setBotModel: async (who, agentId, model) => {
          modelsSet.push({ owner: who, agentId, model });
        },
        botModels: async () => ({
          default: "deepseek-v4.1-flash",
          available: [
            { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
            { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
          ],
        }),
        botDetail: async (_owner, agentId) =>
          agentId.startsWith("bot-") && agentId !== "bot-gone"
            ? {
                id: agentId,
                name: `Name of ${agentId}`,
                title: "Helper",
                description: "Helps.",
                instructions: null,
                servers: [
                  {
                    title: "Trails",
                    url: "https://ok.test/mcp",
                    tools: ["search_trails"],
                  },
                ],
                isolated: false,
                browser: true,
              }
            : null,
        ...(options.canIsolate === undefined
          ? {}
          : { canIsolate: () => options.canIsolate === true }),
        ...(options.principal
          ? { principalBot: async () => options.principal ?? null }
          : {}),
        ...(options.everyBot
          ? { allBots: async () => options.everyBot ?? [] }
          : {}),
        reviewMessage: (grantId) =>
          reviewOauth.countReviewMessage(grantId, REVIEW_MESSAGES),
        startConversation: async (_owner, agentId) => ({
          id: "new",
          agentIds: [agentId],
        }),
      },
    }),
  );
  const call = (
    path: string,
    init: { token?: string; method?: string; body?: unknown } = {},
  ) =>
    routes.request(`http://openbot.test/api/delivery${path}`, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: {
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  return { call, sent, deleted, modelsSet, routes };
}

const mounted = fixture;

async function mint(
  agentIds = ["bot-a"],
  days = 90,
  canPropose = false,
  namedBotsOnly = false,
) {
  const made = await store.mint(owner, {
    label: "script",
    agentIds,
    days,
    canPropose,
    namedBotsOnly,
  });
  if (!made) throw new Error("the store refused a token");
  return made;
}

test("a token is kept only as its digest, and resolves to its person and Bots", async () => {
  const { token, view } = await mint(["bot-a", "bot-a"]);
  expect(token).toMatch(/^obt_[A-Za-z0-9_-]{43}$/);
  expect(view.agentIds).toEqual(["bot-a"]);
  const [row] = await database
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.id, view.id));
  expect(row?.tokenHash).not.toContain(token.slice(4));
  expect(await store.resolve(token)).toEqual({
    id: view.id,
    userId: owner,
    agentIds: ["bot-a"],
    canPropose: false,
    grantId: null,
  });
  expect(await store.resolve(`${token.slice(0, -1)}x`)).toBeNull();
});

test("a token ends when it is revoked, only by its own person, and when it expires", async () => {
  const first = await mint();
  expect(await store.revoke(other, first.view.id)).toBe(false);
  expect(await store.resolve(first.token)).not.toBeNull();
  expect(await store.revoke(owner, first.view.id)).toBe(true);
  expect(await store.resolve(first.token)).toBeNull();
  expect((await store.list(owner)).map((t) => t.id)).not.toContain(
    first.view.id,
  );

  const short = await mint(["bot-a"], 1);
  const before = clock;
  clock = new Date(clock.getTime() + 25 * 60 * 60_000);
  expect(await store.resolve(short.token)).toBeNull();
  clock = before;
});

test("one person holds a bounded number of live tokens", async () => {
  for (const held of await store.list(other))
    await store.revoke(other, held.id);
  for (let made = 0; made < LIVE_TOKENS_PER_PERSON; made += 1)
    expect(
      await store.mint(other, { label: "n", agentIds: ["bot-a"], days: 1 }),
    ).not.toBeNull();
  expect(
    await store.mint(other, { label: "n", agentIds: ["bot-a"], days: 1 }),
  ).toBeNull();
});

test("a token sends to, reads and lists only its own Bots' conversations", async () => {
  const { token } = await mint(["bot-a"]);
  const { call, sent } = mounted();

  const listed = await call("/conversations", { token });
  expect(listed.status).toBe(200);
  expect(
    ((await listed.json()) as { conversations: { id: string }[] })
      .conversations,
  ).toEqual([{ id: "ch", agentIds: ["bot-a", "bot-b"] }] as never);

  const posted = await call("/conversations/ch/messages", {
    token,
    body: { agentId: "bot-a", text: "hello" },
  });
  expect(posted.status).toBe(202);
  expect(sent).toEqual([{ agentId: "bot-a", text: "hello" }]);

  expect((await call("/conversations/ch/messages/m1", { token })).status).toBe(
    200,
  );
  expect(
    (await call("/conversations/ch/history?agentId=bot-a", { token })).status,
  ).toBe(200);

  // The other Bot in the same conversation is not this token's.
  expect(
    (
      await call("/conversations/ch/messages", {
        token,
        body: { agentId: "bot-b", text: "hello" },
      })
    ).status,
  ).toBe(403);
  expect(
    (await call("/conversations/ch/history?agentId=bot-b", { token })).status,
  ).toBe(403);
  expect(
    (await call("/conversations", { token, body: { agentId: "bot-b" } }))
      .status,
  ).toBe(403);
  expect(sent).toHaveLength(1);

  const started = await call("/conversations", {
    token,
    body: { agentId: "bot-a" },
  });
  expect(started.status).toBe(201);
  expect(sent).toHaveLength(1);

  // Started with its first message: one call makes the conversation and queues the question.
  const asked = await call("/conversations", {
    token,
    body: { agentId: "bot-a", text: "first question" },
  });
  expect(asked.status).toBe(201);
  expect(await asked.json()).toEqual({
    conversation: { id: "new", agentIds: ["bot-a"] },
    message: { queued: true, id: "m1" },
  });
  expect(sent.at(-1)).toEqual({ agentId: "bot-a", text: "first question" });
  // Another Bot's is refused before anything is made or sent.
  expect(
    (
      await call("/conversations", {
        token,
        body: { agentId: "bot-b", text: "first question" },
      })
    ).status,
  ).toBe(403);
  expect(sent).toHaveLength(2);
});

test("a token deletes only a conversation one of its Bots is in, and one kept to its named Bots deletes none", async () => {
  const { token } = await mint(["bot-a"]);
  const { call, deleted } = mounted();
  const remove = (id: string, using = token) =>
    call(`/conversations/${id}`, { token: using, method: "DELETE" });

  // Another Bot's conversation, and one that is not there, get the same answer.
  expect((await remove("ch-b")).status).toBe(404);
  expect((await remove("nowhere")).status).toBe(404);
  expect(deleted).toEqual([]);

  expect((await remove("ch")).status).toBe(204);
  expect(deleted).toEqual(["ch"]);

  const named = await mint(["bot-a"], 90, false, true);
  expect((await remove("ch", named.token)).status).toBe(403);
  expect(deleted).toEqual(["ch"]);
});

test("a token lists the Bots it is for, by name, and never one the person can no longer reach", async () => {
  const { token } = await mint(["bot-a", "bot-gone"]);
  const { call } = mounted({ signedIn: owner });
  const listed = await call("/bots", { token });
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({
    bots: [{ id: "bot-a", name: "Name of bot-a", title: "Helper" }],
  });
  // Another token sees its own Bots, not these.
  const other = await mint(["bot-b"]);
  expect(await (await call("/bots", { token: other.token })).json()).toEqual({
    bots: [{ id: "bot-b", name: "Name of bot-b", title: "Helper" }],
  });
  // A signed-in session has the app's own list of Bots, so this one is not for it.
  expect((await call("/bots")).status).toBe(404);
  expect((await call("/bots", { token: "obt_nope" })).status).toBe(401);
});

test("a token that only talks reads the model of each Bot it lists, and what the default is", async () => {
  // Not made with "can propose": a dashboard reads models with a token that can change nothing.
  const { token } = await mint(["bot-own-model", "bot-default-model"]);
  const { call } = mounted({ signedIn: owner });
  expect(await (await call("/bots", { token })).json()).toEqual({
    models: {
      default: "deepseek-v4.1-flash",
      available: [
        { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
        { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
      ],
    },
    bots: [
      {
        id: "bot-own-model",
        name: "Name of bot-own-model",
        title: "Helper",
        model: "claude-haiku-5-5",
      },
      {
        id: "bot-default-model",
        name: "Name of bot-default-model",
        title: "Helper",
        model: null,
      },
    ],
  });
  // What the Bot is told still needs a token that may propose.
  expect((await call("/bots/bot-own-model", { token })).status).toBe(403);
});

test("a token that may propose sets a Bot's model at once, and only to one that is offered", async () => {
  const { token } = await mint(["bot-own-model", "bot-a"], 90, true);
  const { call, modelsSet } = mounted({ signedIn: owner });
  const set = (bot: string, model: unknown, with_ = token) =>
    call(`/bots/${bot}/model`, {
      token: with_,
      method: "PUT",
      body: { model },
    });
  const changed = await set("bot-own-model", "deepseek-v4.1-flash");
  expect(changed.status).toBe(200);
  // What it had, so it can be put back, and what it has now.
  expect(await changed.json()).toMatchObject({
    bot: {
      id: "bot-own-model",
      was: "claude-haiku-5-5",
      model: "deepseek-v4.1-flash",
    },
    models: { default: "deepseek-v4.1-flash" },
  });
  // Back on the deployment's default.
  expect((await set("bot-own-model", null)).status).toBe(200);
  expect(modelsSet).toEqual([
    { owner, agentId: "bot-own-model", model: "deepseek-v4.1-flash" },
    { owner, agentId: "bot-own-model", model: null },
  ]);

  // A model nobody offers, a Bot that chooses its own, and a Bot of another token: none is set.
  const unknown = await set("bot-own-model", "gpt-nope");
  expect(unknown.status).toBe(400);
  expect(((await unknown.json()) as { error: string }).error).toContain(
    "claude-haiku-5-5",
  );
  expect((await set("bot-a", "claude-haiku-5-5")).status).toBe(400);
  expect((await set("bot-b", "claude-haiku-5-5")).status).toBe(403);
  // A token that only talks changes nothing.
  const talker = await mint(["bot-own-model"]);
  expect(
    (await set("bot-own-model", "claude-haiku-5-5", talker.token)).status,
  ).toBe(403);
  expect(modelsSet).toHaveLength(2);
});

test("a token reaches its person's principal Bot whatever it names, and lists it first", async () => {
  // Made for one Bot, before the person had a principal Bot.
  const { token } = await mint(["bot-a"]);
  const { call, sent } = mounted({ signedIn: owner, principal: "bot-main" });
  expect(await (await call("/bots", { token })).json()).toEqual({
    bots: [
      {
        id: "bot-main",
        name: "Name of bot-main",
        title: "Helper",
        principal: true,
      },
      { id: "bot-a", name: "Name of bot-a", title: "Helper" },
    ],
  });
  const started = await call("/conversations", {
    token,
    body: { agentId: "bot-main" },
  });
  expect(started.status).toBe(201);
  expect(
    (
      await call("/conversations/ch/messages", {
        token,
        body: { agentId: "bot-main", text: "hello" },
      })
    ).status,
  ).toBe(202);
  expect(sent).toEqual([{ agentId: "bot-main", text: "hello" }]);
  // Without one, the same token reaches only what it names.
  const plain = mounted({ signedIn: owner });
  expect(
    (
      await plain.call("/conversations", {
        token,
        body: { agentId: "bot-main" },
      })
    ).status,
  ).toBe(403);
});

test("a token made for its named Bots only never reaches the principal Bot", async () => {
  const { token, view } = await mint(["bot-a"], 90, false, true);
  expect(view.namedBotsOnly).toBe(true);
  const { call, sent } = mounted({ signedIn: owner, principal: "bot-main" });
  expect(await (await call("/bots", { token })).json()).toEqual({
    bots: [{ id: "bot-a", name: "Name of bot-a", title: "Helper" }],
  });
  expect(
    (await call("/conversations", { token, body: { agentId: "bot-main" } }))
      .status,
  ).toBe(403);
  expect(
    (
      await call("/conversations/ch/messages", {
        token,
        body: { agentId: "bot-main", text: "hello" },
      })
    ).status,
  ).toBe(403);
  expect(sent).toEqual([]);
  // Its own Bot is still reached.
  expect(
    (await call("/conversations", { token, body: { agentId: "bot-a" } }))
      .status,
  ).toBe(201);
  // And it can only chat: what its Bots are refused in a conversation is refused here too.
  const routines = await call("/conversations/ch/routines", { token });
  expect(routines.status).toBe(403);
  expect(await routines.json()).toEqual({ error: "This token can only chat." });
});

test("a token for all Bots reaches whichever Bots its person can talk to now, a later one included", async () => {
  const { token } = await mint(["*"], 90, true);
  const names = async (everyBot: string[]) => {
    const { call } = mounted({ signedIn: owner, everyBot });
    const listed = (await (await call("/bots", { token })).json()) as {
      bots: { id: string }[];
    };
    return { call, ids: listed.bots.map((bot) => bot.id) };
  };
  const before = await names(["bot-a"]);
  expect(before.ids).toEqual(["bot-a"]);
  expect((await before.call("/bots/bot-new", { token })).status).toBe(403);
  // A Bot made after the token was: reached with no new token, and proposed for.
  const after = await names(["bot-a", "bot-new"]);
  expect(after.ids).toEqual(["bot-a", "bot-new"]);
  expect((await after.call("/bots/bot-new", { token })).status).toBe(200);
  expect(
    (
      await after.call("/proposals", {
        token,
        body: {
          kind: "bot_audience",
          payload: { agentId: "bot-new", audience: "team" },
        },
      })
    ).status,
  ).toBe(201);
  // Where nothing lists the person's Bots, the marker reaches none.
  const { call } = mounted({ signedIn: owner });
  expect(await (await call("/bots", { token })).json()).toEqual({ bots: [] });
});

test("all Bots stands alone, is a person's own choice, and never widens a token kept to its named Bots", async () => {
  const { call } = mounted({ signedIn: owner, everyBot: ["bot-a", "bot-b"] });
  const make = (body: Record<string, unknown>) =>
    call("/tokens", { body: { label: "x", days: 7, ...body } });
  const made = await make({ agentIds: ["*"] });
  expect(made.status).toBe(201);
  const body = (await made.json()) as { id: string; agentIds: string[] };
  expect(body.agentIds).toEqual(["*"]);
  await store.revoke(owner, body.id);
  // Not beside named Bots, and not for a token that reaches only the Bots it names.
  expect((await make({ agentIds: ["*", "bot-a"] })).status).toBe(400);
  expect((await make({ agentIds: ["*"], namedBotsOnly: true })).status).toBe(
    400,
  );
  // One whose row says both, however it came to: it reaches nothing.
  const kept = await mint(["*"], 90, false, true);
  expect(await (await call("/bots", { token: kept.token })).json()).toEqual({
    bots: [],
  });
});

test("the machine account holds the one token its settings name, and no other", async () => {
  const first = `obt_${"m".repeat(43)}`;
  const second = `obt_${"n".repeat(43)}`;
  await applyMachineAccount(database, store, {
    token: first,
    agentIds: ["bot-machine"],
  });
  const grant = await store.resolve(first);
  expect(grant).toMatchObject({
    agentIds: ["bot-machine"],
    namedBotsOnly: true,
  });
  const machine = grant?.userId ?? "";
  machineUsers.push(machine);
  const [person] = await database
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, machine));
  expect(person?.email).toBe(MACHINE_ACCOUNT_EMAIL);
  // Its Bots answer strangers, as the account and not as anybody else.
  expect(await store.answersStrangers(machine, "bot-machine")).toBe(true);
  expect(await store.answersStrangers(owner, "bot-machine")).toBe(false);
  // Applied again as a server restarting does: the same person, the same token.
  await applyMachineAccount(database, store, {
    token: first,
    agentIds: ["bot-machine", "bot-machine-2"],
  });
  expect(await store.resolve(first)).toMatchObject({
    userId: machine,
    agentIds: ["bot-machine", "bot-machine-2"],
  });
  // A changed value replaces the one before.
  await applyMachineAccount(database, store, {
    token: second,
    agentIds: ["bot-machine"],
  });
  expect(await store.resolve(first)).toBeNull();
  expect((await store.resolve(second))?.userId).toBe(machine);
  // A person's own token, copied into the setting, stays that person's and is refused.
  const own = await mint();
  await expect(
    applyMachineAccount(database, store, {
      token: own.token,
      agentIds: ["bot-machine"],
    }),
  ).rejects.toThrow("somebody already holds");
  expect((await store.resolve(own.token))?.userId).toBe(owner);
  expect((await store.resolve(second))?.userId).toBe(machine);
  // Removed settings end it, and the person stays.
  await applyMachineAccount(database, store, null);
  expect(await store.resolve(second)).toBeNull();
  expect(
    await database.select().from(users).where(eq(users.id, machine)),
  ).toHaveLength(1);
});

test("the machine account's settings come together, with a token of the usual shape", () => {
  expect(machineAccountFrom({})).toBeNull();
  expect(() => machineAccountFrom({ MACHINE_ACCOUNT_TOKEN: "x" })).toThrow(
    "set together",
  );
  expect(() =>
    machineAccountFrom({ MACHINE_ACCOUNT_AGENT_IDS: "bot-a" }),
  ).toThrow("set together");
  expect(() =>
    machineAccountFrom({
      MACHINE_ACCOUNT_TOKEN: "obt_short",
      MACHINE_ACCOUNT_AGENT_IDS: "bot-a",
    }),
  ).toThrow("43 characters");
  expect(
    machineAccountFrom({
      MACHINE_ACCOUNT_TOKEN: ` obt_${"a".repeat(43)} `,
      MACHINE_ACCOUNT_AGENT_IDS: "bot-a, bot-b,bot-a",
    }),
  ).toEqual({ token: `obt_${"a".repeat(43)}`, agentIds: ["bot-a", "bot-b"] });
});

test("a Bot answers strangers while a live token kept to its named Bots names it", async () => {
  // A token that also reaches the principal Bot is a person's own script, not a public page.
  await mint(["bot-own"]);
  expect(await store.answersStrangers(owner, "bot-own")).toBe(false);
  const { view } = await mint(["bot-public"], 90, false, true);
  expect(await store.answersStrangers(owner, "bot-public")).toBe(true);
  expect(await store.answersStrangers(owner, "bot-own")).toBe(false);
  expect(await store.answersStrangers("somebody-else", "bot-public")).toBe(
    false,
  );
  await store.revoke(owner, view.id);
  expect(await store.answersStrangers(owner, "bot-public")).toBe(false);
});

test("a token is read on the conversation routes and nowhere else", async () => {
  const { token } = await mint(["bot-a"]);
  const { call } = mounted({ signedIn: owner });
  // Even with a session on the same request, an offered token is answered as a token.
  expect((await call("/tokens", { token })).status).toBe(401);
  expect(
    (
      await call("/tokens", {
        token,
        body: { label: "more", agentIds: ["bot-a"] },
      })
    ).status,
  ).toBe(401);
  expect((await call("/", { token })).status).toBe(401);
  expect(
    (await call("/conversations%2F..%2Ftokens", { token })).status,
  ).not.toBe(200);
});

test("an unknown, malformed or removed person's token is refused", async () => {
  const { token } = await mint(["bot-a"]);
  const live = mounted();
  expect(
    (await live.call("/conversations", { token: "obt_short" })).status,
  ).toBe(401);
  expect(
    (await live.call("/conversations", { token: `obt_${"a".repeat(43)}` }))
      .status,
  ).toBe(401);
  expect(
    (await mounted({ revoked: true }).call("/conversations", { token })).status,
  ).toBe(401);
  // No token at all is the session guard's to answer.
  expect((await live.call("/conversations")).status).toBe(401);
});

test("a signed-in person makes, lists and revokes tokens, for Bots they can reach", async () => {
  for (const held of await store.list(owner))
    await store.revoke(owner, held.id);
  const { call } = mounted({ signedIn: owner });
  expect(
    (await call("/tokens", { body: { label: "x", agentIds: ["nobody"] } }))
      .status,
  ).toBe(400);
  expect(
    (await call("/tokens", { body: { label: "x", agentIds: [] } })).status,
  ).toBe(400);
  const made = await call("/tokens", {
    body: { label: "Claude Code", agentIds: ["bot-a"], days: 7 },
  });
  expect(made.status).toBe(201);
  const body = (await made.json()) as { token: string; id: string };
  expect(body.token).toMatch(/^obt_/);

  const listed = (await (await call("/tokens")).json()) as {
    tokens: Record<string, unknown>[];
  };
  expect(listed.tokens).toHaveLength(1);
  expect(JSON.stringify(listed)).not.toContain(body.token);

  expect((await call(`/tokens/${body.id}`, { method: "DELETE" })).status).toBe(
    204,
  );
  expect((await call(`/tokens/${body.id}`, { method: "DELETE" })).status).toBe(
    404,
  );
  expect(await store.resolve(body.token)).toBeNull();
});

test("a token sets, lists, stops and deletes routines for its own Bots only", async () => {
  const { token } = await mint(["bot-a"]);
  const { call } = mounted();
  const made = await call("/conversations/ch/routines", {
    token,
    body: {
      agentId: "bot-a",
      cron: "*/15 * * * *",
      instruction: "Do the thing.",
      title: "Every 15",
    },
  });
  expect(made.status).toBe(201);
  const routine = (
    (await made.json()) as { routine: { id: string; bot: string } }
  ).routine;
  expect(routine.bot).toBe("bot-a");

  const listed = await call("/conversations/ch/routines", { token });
  expect(
    ((await listed.json()) as { routines: { id: string }[] }).routines.map(
      (row) => row.id,
    ),
  ).toEqual([routine.id]);

  // Another of the person's Bots is not this token's, and the store's own refusals come through.
  expect(
    (
      await call("/conversations/ch/routines", {
        token,
        body: { agentId: "bot-b", cron: "*/15 * * * *", instruction: "x" },
      })
    ).status,
  ).toBe(403);
  const tooOften = await call("/conversations/ch/routines", {
    token,
    body: { agentId: "bot-a", cron: "* * * * *", instruction: "x" },
  });
  expect(tooOften.status).toBe(400);
  expect(await tooOften.text()).toContain("15 minutes");

  const paused = await call(
    `/conversations/ch/routines/${routine.id}/enabled`,
    {
      token,
      method: "PUT",
      body: { enabled: false },
    },
  );
  expect(paused.status).toBe(200);
  expect(
    (
      await call(`/conversations/other/routines/${routine.id}`, {
        token,
        method: "DELETE",
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await call(`/conversations/ch/routines/${routine.id}`, {
        token,
        method: "DELETE",
      })
    ).status,
  ).toBe(204);
});

test("a token gives a routine longer to run, when it is made and afterwards", async () => {
  const { token } = await mint(["bot-a"]);
  const { call } = mounted();
  const body = { agentId: "bot-a", cron: "*/15 * * * *", instruction: "x" };
  const limitOf = async (id: string) =>
    (
      (await (await call("/conversations/ch/routines", { token })).json()) as {
        routines: { id: string; maxMinutes: number | null }[];
      }
    ).routines.find((row) => row.id === id)?.maxMinutes;

  // Made with none, it has the default, which is said as null.
  const plain = (
    (await (
      await call("/conversations/ch/routines", { token, body })
    ).json()) as { routine: { id: string; maxMinutes: number | null } }
  ).routine;
  expect(plain.maxMinutes).toBeNull();
  const long = (
    (await (
      await call("/conversations/ch/routines", {
        token,
        body: { ...body, maxMinutes: 10 },
      })
    ).json()) as { routine: { id: string; maxMinutes: number | null } }
  ).routine;
  expect(long.maxMinutes).toBe(10);

  const limit = (id: string, maxMinutes: unknown, conversation = "ch") =>
    call(`/conversations/${conversation}/routines/${id}/time-limit`, {
      token,
      method: "PUT",
      body: { maxMinutes },
    });
  const raised = await limit(plain.id, 12);
  expect(raised.status).toBe(200);
  expect(await raised.json()).toEqual({ maxMinutes: 12 });
  expect(await limitOf(plain.id)).toBe(12);
  // Null puts the default back.
  expect((await limit(long.id, null)).status).toBe(200);
  expect(await limitOf(long.id)).toBeNull();

  // Past the ceiling, below one, not whole, and at making: all refused, and nothing changes.
  for (const bad of [31, 0, 2.5, "10"])
    expect((await limit(plain.id, bad)).status).toBe(400);
  expect(
    (
      await call("/conversations/ch/routines", {
        token,
        body: { ...body, maxMinutes: 31 },
      })
    ).status,
  ).toBe(400);
  expect(await limitOf(plain.id)).toBe(12);
  // A routine is reached only through its own conversation.
  expect((await limit(plain.id, 10, "other")).status).toBe(404);
  expect((await limit("nope", 10)).status).toBe(404);
});

test("a token sets whether a routine starts every firing from nothing", async () => {
  const { token } = await mint(["bot-a"]);
  const { call } = mounted();
  const body = { agentId: "bot-a", cron: "*/15 * * * *", instruction: "x" };
  const make = async (extra: Record<string, unknown>) =>
    (
      (await (
        await call("/conversations/ch/routines", {
          token,
          body: { ...body, ...extra },
        })
      ).json()) as { routine: { id: string; freshContext: boolean } }
    ).routine;
  const freshOf = async (id: string) =>
    (
      (await (await call("/conversations/ch/routines", { token })).json()) as {
        routines: { id: string; freshContext: boolean }[];
      }
    ).routines.find((row) => row.id === id)?.freshContext;

  // Made with nothing said, it continues its conversation.
  const plain = await make({});
  expect(plain.freshContext).toBe(false);
  expect((await make({ freshContext: true })).freshContext).toBe(true);

  const set = (id: string, freshContext: unknown, conversation = "ch") =>
    call(`/conversations/${conversation}/routines/${id}/fresh-context`, {
      token,
      method: "PUT",
      body: { freshContext },
    });
  const on = await set(plain.id, true);
  expect(on.status).toBe(200);
  expect(await on.json()).toEqual({ freshContext: true });
  expect(await freshOf(plain.id)).toBe(true);
  expect((await set(plain.id, false)).status).toBe(200);
  expect(await freshOf(plain.id)).toBe(false);

  // Only a yes or a no, and only through the routine's own conversation.
  for (const bad of ["true", 1, null])
    expect((await set(plain.id, bad)).status).toBe(400);
  expect((await set(plain.id, true, "other")).status).toBe(404);
  expect((await set("nope", true)).status).toBe(404);
  expect(await freshOf(plain.id)).toBe(false);
});

test("routines cannot be reached with a token on any other path", async () => {
  const { token } = await mint(["bot-a"]);
  const { call } = mounted();
  expect((await call("/tokens", { token })).status).toBe(401);
});

const goodBot = {
  kind: "bot",
  payload: { name: "Ask about trails", roleDescription: "Answer from trails." },
};

test("a token proposes only when it was made to, and asks for exactly what the card shows", async () => {
  const plain = await mint(["bot-a"]);
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });

  expect(
    (await call("/proposals", { token: plain.token, body: goodBot })).status,
  ).toBe(403);
  const made = await call("/proposals", {
    token: proposer.token,
    body: goodBot,
  });
  expect(made.status).toBe(201);
  expect(
    (
      await call("/proposals", {
        token: proposer.token,
        body: {
          kind: "bot",
          payload: {
            ...goodBot.payload,
            servers: [
              {
                title: "Trails",
                url: "https://ok.test/mcp",
                tools: ["search_trails"],
              },
            ],
          },
        },
      })
    ).status,
  ).toBe(201);

  // Nothing here is a credential, an address for a Bot, or a computer.
  for (const payload of [
    { ...goodBot.payload, name: "x".repeat(81) },
    { ...goodBot.payload, roleDescription: "x".repeat(1001) },
    { ...goodBot.payload, isolated: true },
    { ...goodBot.payload, endpoint: "https://evil.test" },
    // A server a Bot asks for is held to the same rules as one proposed alone.
    {
      ...goodBot.payload,
      servers: [{ title: "T", url: "http://plain.test/mcp" }],
    },
    {
      ...goodBot.payload,
      servers: [{ title: "T", url: "https://ok.test/mcp", token: "secret" }],
    },
    {
      ...goodBot.payload,
      servers: Array.from({ length: 4 }, (_, i) => ({
        title: `T${i}`,
        url: `https://ok${i}.test/mcp`,
      })),
    },
  ])
    expect(
      (
        await call("/proposals", {
          token: proposer.token,
          body: { kind: "bot", payload },
        })
      ).status,
    ).toBe(400);
  for (const payload of [
    { title: "Trails", url: "http://insecure.test/mcp" },
    { title: "Trails", url: "not a url" },
    { title: "Trails", url: "https://ok.test/mcp", token: "secret" },
  ])
    expect(
      (
        await call("/proposals", {
          token: proposer.token,
          body: { kind: "mcp_server", payload },
        })
      ).status,
    ).toBe(400);
  expect(
    (
      await call("/proposals", {
        token: proposer.token,
        body: {
          kind: "mcp_server",
          payload: { title: "Trails", url: "https://ok.test/mcp" },
        },
      })
    ).status,
  ).toBe(201);
});

test("a token proposes new instructions only for a Bot it reaches, and only the instructions", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const edit = (payload: Record<string, unknown>) =>
    call("/proposals", {
      token: proposer.token,
      body: { kind: "bot_edit", payload },
    });
  const made = await edit({ agentId: "bot-a", roleDescription: "Answer." });
  expect(made.status).toBe(201);
  expect(
    ((await made.json()) as { proposal: { kind: string; payload: unknown } })
      .proposal,
  ).toMatchObject({
    kind: "bot_edit",
    payload: { agentId: "bot-a", roleDescription: "Answer." },
  });
  // Another of the person's Bots, which this token was not made for.
  expect(
    (await edit({ agentId: "bot-b", roleDescription: "Answer." })).status,
  ).toBe(403);
  // Nothing but the instructions, and no more of them than a Bot's form takes.
  expect(
    (
      await edit({
        agentId: "bot-a",
        roleDescription: "Answer.",
        visibility: "public",
      })
    ).status,
  ).toBe(400);
  expect(
    (await edit({ agentId: "bot-a", roleDescription: "x".repeat(1001) }))
      .status,
  ).toBe(400);
});

test("only a proposing token reads a Bot in full, and only a Bot it is for", async () => {
  const proposer = await mint(["bot-a", "bot-gone"], 90, true);
  const talker = await mint(["bot-a"]);
  const { call } = fixture({ signedIn: owner });
  const read = await call("/bots/bot-a", { token: proposer.token });
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({
    bot: {
      id: "bot-a",
      servers: [{ url: "https://ok.test/mcp", tools: ["search_trails"] }],
    },
  });
  // A token that only talks reads no instructions, and no token reads another's Bot.
  expect((await call("/bots/bot-a", { token: talker.token })).status).toBe(403);
  expect((await call("/bots/bot-b", { token: proposer.token })).status).toBe(
    403,
  );
  // One the person can no longer reach, and a signed-in session, which has the app's own pages.
  expect((await call("/bots/bot-gone", { token: proposer.token })).status).toBe(
    404,
  );
  expect((await call("/bots/bot-a")).status).toBe(404);
});

test("a token asks to delete only a Bot it reaches, and the ask waits for the person", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const ask = (payload: Record<string, unknown>) =>
    call("/proposals", {
      token: proposer.token,
      body: { kind: "bot_delete", payload },
    });
  const made = await ask({ agentId: "bot-a" });
  expect(made.status).toBe(201);
  expect(
    (
      (await made.json()) as {
        proposal: { kind: string; payload: unknown; status: string };
      }
    ).proposal,
  ).toMatchObject({
    kind: "bot_delete",
    payload: { agentId: "bot-a" },
    status: "pending",
  });
  // Another of the person's Bots, and anything beside the Bot's id.
  expect((await ask({ agentId: "bot-b" })).status).toBe(403);
  expect((await ask({ agentId: "bot-a", force: true })).status).toBe(400);
  expect((await ask({})).status).toBe(400);
});

test("a token proposes a model only for a Bot it reaches, and only one that is offered", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const ask = (payload: Record<string, unknown>) =>
    call("/proposals", {
      token: proposer.token,
      body: { kind: "bot_model", payload },
    });
  const good = { agentId: "bot-a", model: "claude-haiku-5-5" };
  const made = await ask(good);
  expect(made.status).toBe(201);
  expect(
    ((await made.json()) as { proposal: { kind: string; payload: unknown } })
      .proposal,
  ).toMatchObject({ kind: "bot_model", payload: good });
  // Null asks for the deployment's own model, which is always there.
  expect((await ask({ agentId: "bot-a", model: null })).status).toBe(201);
  // A model nobody could approve is refused, and the refusal names the ones that could be.
  const refused = await ask({ agentId: "bot-a", model: "gpt-nobody" });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(await refused.json())).toContain("claude-haiku-5-5");
  // Another of the person's Bots, an empty name, and anything beside the two fields.
  expect((await ask({ ...good, agentId: "bot-b" })).status).toBe(403);
  expect((await ask({ ...good, model: "" })).status).toBe(400);
  expect((await ask({ ...good, effort: "high" })).status).toBe(400);
});

test("a token asks for a computer of its own only for a Bot it reaches, and only where one can be made", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const ask =
    (call: ReturnType<typeof fixture>["call"]) =>
    (payload: Record<string, unknown>) =>
      call("/proposals", {
        token: proposer.token,
        body: { kind: "bot_isolated", payload },
      });
  const on = { agentId: "bot-a", isolated: true };
  const off = { agentId: "bot-a", isolated: false };
  // This test files four asks, and a person may have ten waiting. The ones other tests left are
  // put away first, and these after, so no test's room depends on which ran before it.
  const putAway = () =>
    database.delete(tokenProposals).where(eq(tokenProposals.userId, owner));
  await putAway();

  const can = ask(fixture({ signedIn: owner, canIsolate: true }).call);
  const made = await can(on);
  expect(made.status).toBe(201);
  expect(
    (
      (await made.json()) as {
        proposal: { kind: string; payload: unknown; status: string };
      }
    ).proposal,
  ).toMatchObject({ kind: "bot_isolated", payload: on, status: "pending" });
  expect((await can(off)).status).toBe(201);
  // Another of the person's Bots, a word for the switch, none at all, and anything beside it.
  expect((await can({ ...on, agentId: "bot-b" })).status).toBe(403);
  expect((await can({ ...on, isolated: "yes" })).status).toBe(400);
  expect((await can({ agentId: "bot-a" })).status).toBe(400);
  expect((await can({ ...on, runtime: "runsc" })).status).toBe(400);

  // Where no second computer can be made, asking for one is refused and says why. Taking one
  // away is still asked, as the Bot's page always allows it.
  const cannot = ask(fixture({ signedIn: owner, canIsolate: false }).call);
  const refused = await cannot(on);
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(await refused.json())).toContain(
    "can't give a Bot a computer of its own",
  );
  expect((await cannot(off)).status).toBe(201);

  // A deployment that never said is not asked: the Bot's own save decides.
  const unsaid = ask(fixture({ signedIn: owner }).call);
  expect((await unsaid(on)).status).toBe(201);
  await putAway();
});

test("a token asks to take a Bot's browser away, or give it back, only for a Bot it reaches", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const ask = (payload: Record<string, unknown>) =>
    call("/proposals", {
      token: proposer.token,
      body: { kind: "bot_browser", payload },
    });
  // The same room as the test above: a person may have ten waiting.
  const putAway = () =>
    database.delete(tokenProposals).where(eq(tokenProposals.userId, owner));
  await putAway();

  const off = { agentId: "bot-a", browser: false };
  const made = await ask(off);
  expect(made.status).toBe(201);
  expect(
    (
      (await made.json()) as {
        proposal: { kind: string; payload: unknown; status: string };
      }
    ).proposal,
  ).toMatchObject({ kind: "bot_browser", payload: off, status: "pending" });
  expect((await ask({ ...off, browser: true })).status).toBe(201);
  // Another of the person's Bots, a word for the switch, none at all, and anything beside it.
  expect((await ask({ ...off, agentId: "bot-b" })).status).toBe(403);
  expect((await ask({ ...off, browser: "off" })).status).toBe(400);
  expect((await ask({ agentId: "bot-a" })).status).toBe(400);
  expect((await ask({ ...off, tools: [] })).status).toBe(400);
  await putAway();
});

test("a token proposes more tools only for a Bot it reaches, by name, on an https server", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const ask = (payload: Record<string, unknown>) =>
    call("/proposals", {
      token: proposer.token,
      body: { kind: "bot_tools", payload },
    });
  const good = {
    agentId: "bot-a",
    url: "https://ok.test/mcp",
    tools: ["about_repository"],
  };
  const made = await ask(good);
  expect(made.status).toBe(201);
  expect(
    ((await made.json()) as { proposal: { kind: string; payload: unknown } })
      .proposal,
  ).toMatchObject({ kind: "bot_tools", payload: good });
  // Another of the person's Bots, which this token was not made for.
  expect((await ask({ ...good, agentId: "bot-b" })).status).toBe(403);
  // No tools, a server that is not https, and anything beside the three fields.
  expect((await ask({ ...good, tools: [] })).status).toBe(400);
  expect((await ask({ ...good, url: "http://ok.test/mcp" })).status).toBe(400);
  expect((await ask({ ...good, remove: ["search_trails"] })).status).toBe(400);
});

test("a token proposes who a Bot is published to, only for a Bot it reaches, naming everybody", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const ask = (payload: Record<string, unknown>) =>
    call("/proposals", {
      token: proposer.token,
      body: { kind: "bot_audience", payload },
    });
  const people = {
    agentId: "bot-a",
    audience: "people",
    emails: ["a@example.test"],
    groups: ["finance"],
  };
  const made = await ask(people);
  expect(made.status).toBe(201);
  expect(
    ((await made.json()) as { proposal: { kind: string; payload: unknown } })
      .proposal,
  ).toMatchObject({ kind: "bot_audience", payload: people });
  expect((await ask({ agentId: "bot-a", audience: "team" })).status).toBe(201);
  // Another of the person's Bots, which this token was not made for.
  expect((await ask({ ...people, agentId: "bot-b" })).status).toBe(403);
  // Nobody named, something that is not an address, names beside the whole team, and unpublishing.
  expect((await ask({ ...people, emails: [], groups: [] })).status).toBe(400);
  expect((await ask({ ...people, emails: ["not an address"] })).status).toBe(
    400,
  );
  expect(
    (await ask({ agentId: "bot-a", audience: "team", emails: ["a@b.test"] }))
      .status,
  ).toBe(400);
  expect((await ask({ agentId: "bot-a", audience: "nobody" })).status).toBe(
    400,
  );
});

test("a proposal says a server needs a key and never carries one", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const ask = (payload: Record<string, unknown>) =>
    call("/proposals", {
      token: proposer.token,
      body: { kind: "mcp_server", payload },
    });
  const server = { title: "Internal pages", url: "https://ok.test/mcp" };
  const made = await ask({ ...server, needsKey: true });
  expect(made.status).toBe(201);
  expect(
    ((await made.json()) as { proposal: { payload: unknown } }).proposal
      .payload,
  ).toEqual({ ...server, needsKey: true });
  for (const field of ["token", "key", "credential"])
    expect((await ask({ ...server, [field]: "secret" })).status).toBe(400);
});

test("the person sees and answers proposals, a token only reads its own, and an answer stands", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const another = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const made = (await (
    await call("/proposals", { token: proposer.token, body: goodBot })
  ).json()) as { proposal: { id: string } };
  const id = made.proposal.id;

  const waiting = (await (await call("/proposals")).json()) as {
    proposals: { id: string; kind: string }[];
  };
  expect(waiting.proposals.map((p) => p.id)).toContain(id);
  // A token cannot list, answer, or read what another token asked.
  expect((await call("/proposals", { token: proposer.token })).status).toBe(
    403,
  );
  expect(
    (
      await call(`/proposals/${id}/resolve`, {
        token: proposer.token,
        body: { status: "approved", result: {} },
      })
    ).status,
  ).toBe(403);
  expect(
    (await call(`/proposals/${id}`, { token: another.token })).status,
  ).toBe(404);
  const pending = (await (
    await call(`/proposals/${id}`, { token: proposer.token })
  ).json()) as { proposal: { status: string } };
  expect(pending.proposal.status).toBe("pending");

  const answered = await call(`/proposals/${id}/resolve`, {
    body: {
      status: "approved",
      result: { message: "Created.", agentId: "bot-x" },
    },
  });
  expect(answered.status).toBe(204);
  const done = (await (
    await call(`/proposals/${id}`, { token: proposer.token })
  ).json()) as {
    proposal: { status: string; result: { agentId: string } };
  };
  expect(done.proposal.status).toBe("approved");
  expect(done.proposal.result.agentId).toBe("bot-x");
  // Answering again changes nothing, and it is gone from the waiting list.
  expect(
    (
      await call(`/proposals/${id}/resolve`, {
        body: { status: "declined", result: {} },
      })
    ).status,
  ).toBe(404);
  const after = (await (await call("/proposals")).json()) as {
    proposals: { id: string }[];
  };
  expect(after.proposals.map((p) => p.id)).not.toContain(id);
});

test("only so many proposals wait at once, so a leaked token cannot fill the inbox", async () => {
  const proposer = await mint(["bot-a"], 90, true);
  const { call } = fixture({ signedIn: owner });
  const waiting = (await (await call("/proposals")).json()) as {
    proposals: unknown[];
  };
  let refused = 0;
  for (let i = waiting.proposals.length; i < PENDING_PER_PERSON + 2; i++) {
    const response = await call("/proposals", {
      token: proposer.token,
      body: goodBot,
    });
    if (response.status !== 201) refused += 1;
  }
  expect(refused).toBeGreaterThan(0);
});

test("the hosted MCP reaches exactly what the token reaches, through the real routes", async () => {
  const { token } = await mint(["bot-a"], 90, false);
  const { routes } = fixture({ signedIn: owner });
  const mcp = createMcpHandler({
    dispatch: (request) => routes.fetch(request),
    verify: async (candidate) => Boolean(await store.resolve(candidate)),
  });
  const tool = async (name: string, args: Record<string, unknown>) => {
    const response = await mcp(
      new Request("https://openbot.test/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
    );
    expect(response.status).toBe(200);
    return (
      (await response.json()) as {
        result: { isError?: boolean; content: { text: string }[] };
      }
    ).result;
  };

  // Its own Bot's conversations are listed, and only those.
  const listed = await tool("list_conversations", {});
  expect(listed.isError).toBeUndefined();
  expect(JSON.parse(listed.content[0]?.text ?? "[]")).toEqual([
    expect.objectContaining({ conversation: "ch" }),
  ]);
  // A Bot the token does not name is refused by the route, and the refusal reaches the caller.
  const other = await tool("send_message", {
    bot: "bot-b",
    text: "hello",
    conversation: "ch",
    wait_seconds: 0,
  });
  expect(other.isError).toBe(true);
  expect(other.content[0]?.text).toContain("403");
  // A token made without "can propose" cannot propose, however it asks.
  const proposed = await tool("propose_bot", {
    name: "Ask",
    instructions: "Answer.",
  });
  expect(proposed.isError).toBe(true);
  expect(proposed.content[0]?.text).toContain("may not propose");
  // A token is refused at the door once revoked.
  await store.revoke(owner, (await store.list(owner))[0]?.id ?? "");
});

test("the review account's token chats, a few messages a day, and does nothing else", async () => {
  const client = await reviewOauth.registerClient({
    name: "Review app",
    redirectUris: ["com.example.review:/cb"],
  });
  reviewClients.push(client.id);
  const set = await reviewOauth.grantDirectly({
    userId: owner,
    clientId: client.id,
    agentIds: ["bot-a"],
    reviewKey: "key-one",
  });
  const token = set.access_token;
  const { call, sent } = fixture({ signedIn: owner });
  const say = () =>
    call("/conversations/ch/messages", {
      token,
      body: { agentId: "bot-a", text: "hello" },
    });

  // Chat works up to the day's limit, and the next message is refused and not sent.
  expect((await call("/bots", { token })).status).toBe(200);
  expect((await say()).status).toBe(202);
  expect((await say()).status).toBe(202);
  const over = await say();
  expect(over.status).toBe(429);
  expect(sent.length).toBe(2);
  // A conversation started with its first message is a message too, and is refused the same.
  expect(
    (
      await call("/conversations", {
        token,
        body: { agentId: "bot-a", text: "hello" },
      })
    ).status,
  ).toBe(429);
  expect(sent.length).toBe(2);
  // Reading and starting a conversation are not counted.
  expect(
    (await call("/conversations/ch/messages/m1", { token })).status,
  ).not.toBe(429);

  // No routine and no proposal, in any form.
  for (const [path, method, body] of [
    ["/conversations/ch/routines", "GET"],
    [
      "/conversations/ch/routines",
      "POST",
      { agentId: "bot-a", cron: "* * * * *", instruction: "x" },
    ],
    ["/proposals", "GET"],
    [
      "/proposals",
      "POST",
      { kind: "bot", payload: { name: "x", roleDescription: "y" } },
    ],
  ] as const)
    expect(
      (await call(path, { token, method, ...(body ? { body } : {}) })).status,
    ).toBe(403);

  // It is not listed as an app, and ending it is configuration's job: a new sign-in replaces it,
  // and a different key ends it.
  expect((await reviewOauth.grants(owner)).length).toBe(0);
  await reviewOauth.endReviewGrants("key-one");
  expect((await call("/bots", { token })).status).toBe(200);
  await reviewOauth.endReviewGrants("key-two");
  expect((await call("/bots", { token })).status).toBe(401);
  // Nothing is left to count against once it has ended.
  expect(
    await reviewOauth.countReviewMessage("grant_unknown", REVIEW_MESSAGES),
  ).toBe(false);
});
