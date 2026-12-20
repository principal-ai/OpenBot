import { expect, test } from "bun:test";
import {
  BOT_READER_MAX_BOTS,
  botReaderFrom,
  createBotReaderRoutes,
} from "../src/delivery/bot-reader";
import type { RoutineReport } from "../src/delivery/routine-report";

/*
 * The key another site of ours reads Bots with. It belongs to nobody and only reads: the Bots the
 * deployment names, at one address, and nothing about any other Bot for somebody without the key.
 */

const KEY = `obr_${"k".repeat(43)}`;
const BOT = {
  id: "agent_a",
  name: "Ask about trails",
  title: "Answers from code trails",
  description: "Answers questions about how code works.",
  instructions: "Search first.",
  servers: [
    { title: "Trails", url: "https://trails.test/mcp", tools: ["get_trail"] },
  ],
  isolated: false,
  browser: true,
  model: null,
  models: { default: "m", available: [{ id: "m", label: "M" }] },
};

const LISTED = [
  { id: "agent_b", name: "Trail Builder", title: "Writes trails", model: "m" },
  { id: "agent_a", name: "Ask about trails", title: "Answers", model: null },
  // One that runs at an address of its own says no model.
  { id: "agent_c", name: "Research harness", title: "" },
];

function routes(agentIds: string[]) {
  const asked: string[] = [];
  const app = createBotReaderRoutes({
    reader: { key: KEY, agentIds },
    detail: async (agentId) => {
      asked.push(agentId);
      return agentId === BOT.id ? BOT : null;
    },
    list: async () => LISTED,
    models: async () => BOT.models,
  });
  const get = (path: string, authorization?: string) =>
    app.request(path, { headers: authorization ? { authorization } : {} });
  return { get, asked };
}

test("the reader is off unless both settings are there, and a mistake in them is said", () => {
  expect(botReaderFrom({})).toBeNull();
  expect(
    botReaderFrom({
      BOT_READER_KEY: ` ${KEY} `,
      BOT_READER_AGENT_IDS: "agent_a, agent_b,agent_a",
    }),
  ).toEqual({ key: KEY, agentIds: ["agent_a", "agent_b"] });
  expect(
    botReaderFrom({ BOT_READER_KEY: KEY, BOT_READER_AGENT_IDS: "*" }),
  ).toEqual({ key: KEY, agentIds: ["*"] });
  expect(() => botReaderFrom({ BOT_READER_KEY: KEY })).toThrow("together");
  expect(() => botReaderFrom({ BOT_READER_AGENT_IDS: "agent_a" })).toThrow(
    "together",
  );
  // A person's token is not a reader's key, and neither is something short.
  for (const key of [`obt_${"k".repeat(43)}`, "obr_short", "k".repeat(47)])
    expect(() =>
      botReaderFrom({ BOT_READER_KEY: key, BOT_READER_AGENT_IDS: "agent_a" }),
    ).toThrow("obr_");
  expect(() =>
    botReaderFrom({ BOT_READER_KEY: KEY, BOT_READER_AGENT_IDS: "*,agent_a" }),
  ).toThrow("not both");
  expect(() =>
    botReaderFrom({
      BOT_READER_KEY: KEY,
      BOT_READER_AGENT_IDS: Array.from(
        { length: BOT_READER_MAX_BOTS + 1 },
        (_, index) => `agent_${index}`,
      ).join(","),
    }),
  ).toThrow("more than");
});

test("with the key, a named Bot is read in full, without what its model may be set to", async () => {
  const { get } = routes(["agent_a"]);
  const response = await get("/bots/agent_a", `Bearer ${KEY}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { models: _models, ...shown } = BOT;
  expect(await response.json()).toEqual({ bot: shown });
});

test("without the key nothing is read, and the refusal says nothing about the Bot", async () => {
  const { get, asked } = routes(["agent_a"]);
  for (const authorization of [
    undefined,
    "Bearer",
    `Bearer ${KEY}x`,
    `Bearer ${KEY.slice(0, -1)}`,
    `Bearer obt_${"k".repeat(43)}`,
    `Basic ${KEY}`,
    KEY,
  ])
    for (const path of ["/bots/agent_a", "/bots/agent_none", "/bots"]) {
      const response = await get(path, authorization);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: "This key is not accepted.",
      });
    }
  expect(asked).toEqual([]);
});

test("the key reads only the Bots named, or every Bot when * is named", async () => {
  const named = routes(["agent_a"]);
  expect((await named.get("/bots/agent_b", `Bearer ${KEY}`)).status).toBe(403);
  // Refused before the Bot is looked for.
  expect(named.asked).toEqual([]);

  const every = routes(["*"]);
  expect((await every.get("/bots/agent_a", `Bearer ${KEY}`)).status).toBe(200);
  expect((await every.get("/bots/agent_gone", `Bearer ${KEY}`)).status).toBe(
    404,
  );
});

test("the list is the Bots the key reads and no others, by name, with each one's model and what none means", async () => {
  const every = await routes(["*"]).get("/bots", `Bearer ${KEY}`);
  expect(every.status).toBe(200);
  expect(every.headers.get("cache-control")).toBe("no-store");
  expect(await every.json()).toEqual({
    models: BOT.models,
    bots: [LISTED[1], LISTED[2], LISTED[0]],
  });

  const named = await routes(["agent_b", "agent_gone"]).get(
    "/bots",
    `Bearer ${KEY}`,
  );
  expect(((await named.json()) as { bots: unknown[] }).bots).toEqual([
    LISTED[0],
  ]);
});

test("it only reads: nothing is changed at either address", async () => {
  const app = createBotReaderRoutes({
    reader: { key: KEY, agentIds: ["*"] },
    detail: async () => BOT,
    list: async () => LISTED,
    models: async () => BOT.models,
  });
  for (const method of ["POST", "PUT", "PATCH", "DELETE"])
    for (const path of ["/bots/agent_a", "/bots"])
      expect(
        (
          await app.request(path, {
            method,
            headers: { authorization: `Bearer ${KEY}` },
          })
        ).status,
      ).toBe(404);
});

/*
 * How the Bots' routines ran, for a page on another site. Figures only: by Bot and hour, and by
 * routine. Only the Bots the key reads are added up, and a run's error never leaves.
 */

const NOW = new Date("2026-12-20T21:20:00Z");
const at = (iso: string) => new Date(`2026-12-20T${iso}Z`);
const usage = (inputTokens: number, outputTokens: number) => ({
  calls: 1,
  inputTokens,
  cachedTokens: 0,
  outputTokens,
  reasoningTokens: 0,
});
const ROUTINES = [
  {
    id: "r1",
    title: "Trails for acme/api",
    agentId: "agent_b",
    enabled: true,
    maxMinutes: null,
  },
  { id: "r2", title: null, agentId: "agent_b", enabled: false, maxMinutes: 10 },
  {
    id: "r3",
    title: "Outline of acme/web",
    agentId: "agent_a",
    enabled: true,
    maxMinutes: null,
  },
];
const run = (
  routineId: string,
  started: string,
  seconds: number | null,
  status: "succeeded" | "failed" | "skipped" | "waiting" | null,
  error: string | null = null,
) => ({
  routineId,
  startedAt: at(started),
  finishedAt:
    seconds === null ? null : new Date(at(started).getTime() + seconds * 1000),
  status,
  error,
  usage: status === null ? null : usage(1000, 200),
});
const RUNS = [
  run("r1", "19:00:05", 100, "succeeded"),
  run(
    "r1",
    "20:00:05",
    300,
    "failed",
    "The run was stopped after 300s. Bearer sk-secret",
  ),
  run("r1", "21:00:05", null, null),
  // An older build's wording: only how long it took says it ran out of time. Its limit is ten minutes.
  run(
    "r2",
    "20:10:00",
    598,
    "failed",
    "The Bot stopped before it finished answering",
  ),
  run("r2", "20:30:00", 40, "failed", "headless tool continuation limit"),
  run(
    "r2",
    "20:40:00",
    20,
    "failed",
    "The Bot finished without saying anything",
  ),
  run("r2", "20:50:00", 30, "failed", "500 from upstream"),
  run("r2", "20:55:00", 90, "skipped"),
  run("r3", "20:00:00", 60, "succeeded"),
  // A routine that is not listed is not counted.
  run("gone", "20:00:00", 60, "succeeded"),
];

function report(agentIds: string[], given: { routineRuns?: boolean } = {}) {
  const sinces: Date[] = [];
  const app = createBotReaderRoutes({
    reader: { key: KEY, agentIds },
    detail: async () => null,
    list: async () => LISTED,
    models: async () => BOT.models,
    now: () => NOW,
    ...(given.routineRuns === false
      ? {}
      : {
          routineRuns: async (since: Date) => {
            sinces.push(since);
            return { routines: ROUTINES, runs: RUNS, sweptAt: at("21:19:00") };
          },
        }),
  });
  const get = (
    path: string,
    authorization: string | undefined = `Bearer ${KEY}`,
  ) => app.request(path, { headers: authorization ? { authorization } : {} });
  return { get, sinces };
}

test("routine runs are added up by Bot and hour and by routine, for the Bots the key reads", async () => {
  const { get, sinces } = report(["*"]);
  const response = await get("/routine-runs?hours=3");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  // Three hours ending in the one now is in: 19:00, 20:00 and 21:00.
  expect(sinces).toEqual([at("19:00:00")]);
  const body = (await response.json()) as RoutineReport;
  expect(body.since).toBe("2026-12-20T19:00:00.000Z");
  expect(body.sweptAt).toBe("2026-12-20T21:19:00.000Z");
  expect(body.bots).toEqual([
    { id: "agent_a", name: "Ask about trails" },
    { id: "agent_b", name: "Trail Builder" },
  ]);

  // Every Bot has every hour, the empty ones included.
  expect(body.hours).toHaveLength(6);
  const hour = (bot: string, time: string) =>
    body.hours.find(
      (each) => each.bot === bot && each.hour === `2026-12-20T${time}:00.000Z`,
    );
  expect(hour("agent_b", "19:00")).toMatchObject({
    ran: 1,
    succeeded: 1,
    failed: 0,
    tokens: 1200,
  });
  expect(hour("agent_b", "20:00")).toEqual({
    bot: "agent_b",
    hour: "2026-12-20T20:00:00.000Z",
    ran: 2,
    succeeded: 0,
    failed: 5,
    skipped: 1,
    stops: { timeLimit: 2, toolLimit: 1, silent: 1, other: 1 },
    tokens: 7200,
  });
  // A run still in flight is a routine that ran, and has not ended any way yet.
  expect(hour("agent_b", "21:00")).toMatchObject({
    ran: 1,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    tokens: 0,
  });
  expect(hour("agent_a", "19:00")).toMatchObject({ ran: 0, succeeded: 0 });
  expect(hour("agent_a", "20:00")).toMatchObject({ ran: 1, succeeded: 1 });

  const routine = (id: string) => body.routines.find((each) => each.id === id);
  expect(routine("r1")).toMatchObject({
    title: "Trails for acme/api",
    bot: "agent_b",
    enabled: true,
    limitSeconds: 300,
    succeeded: 1,
    failed: 1,
    medianSeconds: 300,
    worstSeconds: 300,
    lastRanAt: "2026-12-20T21:00:05.000Z",
    lastStop: "timeLimit",
  });
  // The skipped run's ninety seconds are not a duration of the work.
  expect(routine("r2")).toMatchObject({
    title: "",
    enabled: false,
    limitSeconds: 600,
    failed: 4,
    skipped: 1,
    stops: { timeLimit: 1, toolLimit: 1, silent: 1, other: 1 },
    medianSeconds: 40,
    worstSeconds: 598,
  });
  // Its newest finished run was skipped, which is no kind of failure.
  expect(routine("r2")?.lastStop).toBeUndefined();
  expect(routine("r3")?.lastStop).toBeUndefined();
  expect(routine("gone")).toBeUndefined();

  // No error text leaves, whatever was in it.
  const sent = JSON.stringify(body);
  expect(sent).not.toContain("sk-secret");
  expect(sent).not.toContain("upstream");
});

test("routine runs of a Bot the key does not read are left out, and the key is asked for", async () => {
  const { get } = report(["agent_a"]);
  const body = (await (await get("/routine-runs")).json()) as RoutineReport;
  expect(body.bots).toEqual([{ id: "agent_a", name: "Ask about trails" }]);
  expect(body.routines.map((each) => each.id)).toEqual(["r3"]);
  expect(body.hours.every((each) => each.bot === "agent_a")).toBe(true);
  // A day when no span is asked for.
  expect(body.hours).toHaveLength(24);

  expect((await get("/routine-runs", "")).status).toBe(401);
  expect((await get("/routine-runs", "Bearer obr_wrong")).status).toBe(401);
  for (const hours of ["0", "169", "1.5", "week"])
    expect((await get(`/routine-runs?hours=${hours}`)).status).toBe(400);
  expect(
    (await report(["*"], { routineRuns: false }).get("/routine-runs")).status,
  ).toBe(404);
});
