import { expect, test } from "bun:test";
import { registeredAgentFromRow } from "../src/copilot";
import { createMcpHandler } from "../src/mcp/handler";

/*
 * "What it does" is held to 1000 characters because people read it on the Bot's page and it is in
 * the prompt that chooses a Bot. A Bot that needs more is told the rest in its instructions, which
 * are kept apart and may run to 20,000. These hold the two ends of that: the Bot is told both, in
 * order, and something proposing a Bot over MCP can send both.
 */

test("a Bot that runs here is told what it does and then its instructions", () => {
  const bot = registeredAgentFromRow({
    id: "expenses",
    name: "Expenses",
    type: "built_in",
    configuration: {
      systemPrompt: "Review receipts.",
      standingInstructions: "  Ask before approving anything over $500.  ",
    },
    title: "Finance",
    roleDescription: "Review receipts.",
  });
  if (bot?.type !== "built_in") throw new Error("the Bot did not parse");
  expect(bot.systemPrompt).toBe(
    "Review receipts.\n\nAsk before approving anything over $500.",
  );
});

test("a Bot that runs here with no instructions is told what it does and nothing more", () => {
  const bot = registeredAgentFromRow({
    id: "expenses",
    name: "Expenses",
    type: "built_in",
    configuration: { systemPrompt: "Review receipts." },
    title: "Finance",
    roleDescription: "Review receipts.",
  });
  if (bot?.type !== "built_in") throw new Error("the Bot did not parse");
  expect(bot.systemPrompt).toBe("Review receipts.");
});

const TOKEN = `obt_${"a".repeat(43)}`;

/** Calls propose_bot over MCP and answers what was sent on to the proposals route, if anything. */
async function propose(args: Record<string, unknown>) {
  const sent: unknown[] = [];
  const mcp = createMcpHandler({
    dispatch: async (request) => {
      sent.push(await request.json());
      return Response.json({ proposal: { id: "p1", status: "pending" } });
    },
    verify: async (token) => token === TOKEN,
  });
  const response = await mcp(
    new Request("https://openbot.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "propose_bot", arguments: args },
      }),
    }),
  );
  const answer = (await response.json()) as {
    result?: { isError?: boolean; content?: { text: string }[] };
  };
  return { sent, result: answer.result };
}

const LONG = "Check each receipt against the policy. ".repeat(60).trim();

test("a proposed Bot's short instructions are still what it does", async () => {
  const { sent } = await propose({ name: "Ask", instructions: "Answer." });
  expect(sent).toEqual([
    { kind: "bot", payload: { name: "Ask", roleDescription: "Answer." } },
  ]);
});

test("a proposed Bot may bring instructions past 1000 characters beside what it does", async () => {
  expect(LONG.length).toBeGreaterThan(1000);
  const { sent } = await propose({
    name: "Expenses",
    description: "Reviews receipts.",
    instructions: LONG,
  });
  expect(sent).toEqual([
    {
      kind: "bot",
      payload: {
        name: "Expenses",
        roleDescription: "Reviews receipts.",
        instructions: LONG,
      },
    },
  ]);
});

test("long instructions with nothing to show people are refused, and nothing is proposed", async () => {
  const { sent, result } = await propose({
    name: "Expenses",
    instructions: LONG,
  });
  expect(sent).toEqual([]);
  expect(result?.isError).toBe(true);
  expect(result?.content?.[0]?.text).toContain("need a description");
});
