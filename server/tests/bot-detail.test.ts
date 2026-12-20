import { expect, test } from "bun:test";
import { botDetailOf, shownAddress } from "../src/delivery/bot-detail";

/*
 * A proposing token reads a Bot before it asks to change it. What it reads has to name each server
 * by an address the person's card can match, list only the tools the Bot may call, and never carry
 * a key that rides in a server's address.
 */

const BOT = {
  id: "bot-a",
  name: "Ask about trails",
  title: "Answers from code trails",
  roleDescription: "Answers questions about how code works.",
};

test("a Bot's grants are grouped by server, with each server's address and tool names", async () => {
  const asked: string[][] = [];
  const detail = await botDetailOf(
    { ...BOT, instructions: "  Search first.  " },
    ["trails/search_trails", "trails/get_trail", "notes/read/all", "/odd"],
    async (ids) => {
      asked.push(ids);
      return [
        { id: "trails", title: "Trails", url: "https://trails.test/mcp" },
        { id: "notes", title: "Notes", url: "https://notes.test/mcp?key=s3" },
      ];
    },
  );
  expect(asked).toEqual([["trails", "notes"]]);
  expect(detail).toEqual({
    id: "bot-a",
    name: "Ask about trails",
    title: "Answers from code trails",
    description: "Answers questions about how code works.",
    instructions: "Search first.",
    servers: [
      { title: "Notes", url: "https://notes.test/mcp", tools: ["read/all"] },
      {
        title: "Trails",
        url: "https://trails.test/mcp",
        tools: ["get_trail", "search_trails"],
      },
    ],
    isolated: false,
    browser: true,
  });
});

test("a Bot says whether it is given its browser, and one that never said has it", async () => {
  const read = (profile: Parameters<typeof botDetailOf>[0]) =>
    botDetailOf(profile, [], async () => []);
  expect((await read({ ...BOT, browser: false })).browser).toBe(false);
  expect((await read({ ...BOT, browser: true })).browser).toBe(true);
  expect((await read(BOT)).browser).toBe(true);
});

test("a Bot says whether it was given a computer of its own", async () => {
  const read = (profile: Parameters<typeof botDetailOf>[0]) =>
    botDetailOf(profile, [], async () => []);
  expect((await read({ ...BOT, isolated: true })).isolated).toBe(true);
  expect((await read({ ...BOT, isolated: false })).isolated).toBe(false);
});

test("a Bot with no grants reads no server, and one with no instructions says so", async () => {
  let read = false;
  const detail = await botDetailOf(BOT, [], async () => {
    read = true;
    return [];
  });
  expect(read).toBe(false);
  expect(detail.servers).toEqual([]);
  expect(detail.instructions).toBeNull();
});

test("an address is shown without what may hold a key", () => {
  expect(shownAddress("https://u:p@a.test/mcp?token=abc#frag")).toBe(
    "https://a.test/mcp",
  );
  expect(shownAddress("not an address")).toBe("");
});

const MODELS = {
  default: "deepseek-v4.1-flash",
  available: [
    { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  ],
};

test("a Bot that runs on this deployment's model reads its model and the ones it may be given", async () => {
  const none = await botDetailOf(
    { ...BOT, runsOnOpenBotModel: true },
    [],
    async () => [],
    MODELS,
  );
  // Null is the deployment's default, which `models.default` names.
  expect(none.model).toBeNull();
  expect(none.models).toEqual(MODELS);
  const own = await botDetailOf(
    { ...BOT, model: "claude-haiku-5-5", runsOnOpenBotModel: true },
    [],
    async () => [],
    MODELS,
  );
  expect(own.model).toBe("claude-haiku-5-5");
});

test("a Bot that runs somewhere else reads no model: it chooses its own, and none can be proposed", async () => {
  const detail = await botDetailOf(BOT, [], async () => [], MODELS);
  expect("model" in detail).toBe(false);
  expect("models" in detail).toBe(false);
});
