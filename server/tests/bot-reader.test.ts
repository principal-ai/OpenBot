import { expect, test } from "bun:test";
import {
  BOT_READER_MAX_BOTS,
  botReaderFrom,
  createBotReaderRoutes,
} from "../src/delivery/bot-reader";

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
