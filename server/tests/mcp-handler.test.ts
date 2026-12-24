import { expect, test } from "bun:test";
import { createMcpHandler } from "../src/mcp/handler";
import {
  createInternalPages,
  internalPagesFrom,
} from "../src/mcp/internal-pages";
import { createTrailsProxy } from "../src/mcp/trails-proxy";

// biome-ignore lint/suspicious/noExplicitAny: the tests read JSON-RPC replies without describing every shape.
type Json = any;

const TOKEN = `obt_${"a".repeat(43)}`;

const post = (body: unknown, token: string | null = TOKEN) =>
  new Request("https://openbot.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

/** A trails server that answers the two calls a proxy makes, and counts how often it was asked. */
function trailsServer(options: { down?: boolean } = {}) {
  const asked: string[] = [];
  const fetch = async (_url: string, init?: RequestInit) => {
    if (options.down) throw new Error("connection refused");
    const message = JSON.parse(String(init?.body));
    asked.push(message.method);
    if (message.method === "tools/list")
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: {
          tools: [
            {
              name: "search_trails",
              description: "Search trails.",
              inputSchema: {
                type: "object",
                properties: { query: { type: "string" } },
              },
            },
            // A trail tool may not shadow one of Principal AI's own.
            { name: "send_message", inputSchema: { type: "object" } },
          ],
        },
      });
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: {
        content: [
          { type: "text", text: `found ${message.params.arguments.query}` },
        ],
      },
    });
  };
  return { fetch, asked };
}

function handler(
  options: { dispatch?: (r: Request) => Response; down?: boolean } = {},
) {
  const seen: { url: string; auth: string | null; method: string }[] = [];
  const trails = trailsServer({ down: options.down });
  const mcp = createMcpHandler({
    dispatch:
      options.dispatch ??
      ((request) => {
        seen.push({
          url: request.url,
          auth: request.headers.get("authorization"),
          method: request.method,
        });
        return Response.json({ conversations: [], nextCursor: null });
      }),
    verify: async (token) => token === TOKEN,
    trails: createTrailsProxy({
      url: "https://trails.test/mcp",
      fetch: trails.fetch,
    }),
  });
  return { mcp, seen, trails };
}

const rpc = async (mcp: (r: Request) => Promise<Response>, body: unknown) =>
  (await (await mcp(post(body))).json()) as { result: Json; error?: Json };

test("a request without a live token is refused at the door, and only POST is served", async () => {
  const { mcp } = handler();
  const none = await mcp(post({ jsonrpc: "2.0", id: 1, method: "ping" }, null));
  expect(none.status).toBe(401);
  expect(none.headers.get("www-authenticate")).toContain("Bearer");
  expect(
    (
      await mcp(
        post(
          { jsonrpc: "2.0", id: 1, method: "ping" },
          `obt_${"b".repeat(43)}`,
        ),
      )
    ).status,
  ).toBe(401);
  expect(
    (await mcp(post({ jsonrpc: "2.0", id: 1, method: "ping" }, "nope"))).status,
  ).toBe(401);
  expect(
    (await mcp(new Request("https://openbot.test/mcp", { method: "GET" })))
      .status,
  ).toBe(405);
});

test("it initializes, lists its own tools with schemas, and adds the trails tools without letting them shadow its own", async () => {
  const { mcp } = handler();
  const init = await rpc(mcp, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18" },
  });
  expect(init.result.protocolVersion).toBe("2025-06-18");
  expect(init.result.serverInfo.name).toBe("principal-ai-team");
  expect(
    (await mcp(post({ jsonrpc: "2.0", method: "notifications/initialized" })))
      .status,
  ).toBe(202);

  const listed = (
    await rpc(mcp, { jsonrpc: "2.0", id: 2, method: "tools/list" })
  ).result.tools as { name: string; inputSchema: Json; annotations?: Json }[];
  const names = listed.map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining([
      "list_conversations",
      "send_message",
      "create_routine",
      "read_bot",
      "propose_bot",
      "propose_bot_instructions",
      "propose_bot_tools",
      "set_bot_model",
      "propose_bot_model",
      "propose_bot_isolated",
      "propose_bot_browser",
      "propose_bot_delete",
      "propose_bot_audience",
      "proposal_status",
      "search_trails",
    ]),
  );
  // One send_message, and it is Principal AI's.
  expect(names.filter((n) => n === "send_message")).toHaveLength(1);
  const send = listed.find((t) => t.name === "send_message");
  expect(send?.inputSchema.required).toEqual(
    expect.arrayContaining(["bot", "text"]),
  );
  expect(send?.inputSchema.properties.wait_seconds.maximum).toBe(85);
  expect(
    listed.find((t) => t.name === "delete_routine")?.annotations
      .destructiveHint,
  ).toBe(true);
});

test("a tool call goes into the server as the token's own request, and its refusals come back as the tool's error", async () => {
  const { mcp, seen } = handler();
  const ok = await rpc(mcp, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "list_conversations", arguments: {} },
  });
  expect(JSON.parse(ok.result.content[0].text)).toEqual([]);
  expect(seen[0]).toMatchObject({
    method: "GET",
    auth: `Bearer ${TOKEN}`,
  });
  expect(new URL(seen[0]?.url ?? "").pathname).toBe(
    "/api/delivery/conversations",
  );

  const refused = handler({
    dispatch: () =>
      Response.json(
        { error: "This token is not for that Bot." },
        { status: 403 },
      ),
  });
  const result = (
    await rpc(refused.mcp, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_routines", arguments: { conversation: "c" } },
    })
  ).result;
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("403");
  expect(result.content[0].text).toContain("not for that Bot");

  const bad = (
    await rpc(mcp, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "send_message", arguments: { bot: "b" } },
    })
  ).result;
  expect(bad.isError).toBe(true);
  expect(bad.content[0].text).toContain("don't fit");
  expect(
    (
      await rpc(mcp, {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "nope" },
      })
    ).error.code,
  ).toBe(-32602);
});

test("a trails call is forwarded unchanged and carries none of the token's authority", async () => {
  const { mcp, trails, seen } = handler();
  const result = (
    await rpc(mcp, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "search_trails", arguments: { query: "retry" } },
    })
  ).result;
  expect(result.content[0].text).toBe("found retry");
  expect(trails.asked).toContain("tools/call");
  // It never reached the delivery routes.
  expect(seen).toEqual([]);
});

test("the trails list is cached, and a trails server that is down costs only its tools", async () => {
  const live = handler();
  await rpc(live.mcp, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  await rpc(live.mcp, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  expect(live.trails.asked.filter((m) => m === "tools/list")).toHaveLength(1);

  const down = handler({ down: true });
  const names = (
    await rpc(down.mcp, { jsonrpc: "2.0", id: 1, method: "tools/list" })
  ).result.tools.map((t: { name: string }) => t.name);
  expect(names).toContain("send_message");
  expect(names).not.toContain("search_trails");
  const call = (
    await rpc(down.mcp, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "search_trails", arguments: { query: "x" } },
    })
  ).error;
  // Not owned while it is down, so it is an unknown tool rather than a hang.
  expect(call.code).toBe(-32602);
});

test("a bad token is told it is invalid, and one request cannot fan out into a flood", async () => {
  const mcp = createMcpHandler({
    dispatch: () => Response.json({ conversations: [], nextCursor: null }),
    verify: async (token) => token === TOKEN,
    resourceMetadata:
      "https://openbot.test/.well-known/oauth-protected-resource/mcp",
  });
  const missing = await mcp(
    post({ jsonrpc: "2.0", id: 1, method: "ping" }, null),
  );
  expect(missing.headers.get("www-authenticate")).not.toContain(
    "invalid_token",
  );
  const bad = await mcp(
    post({ jsonrpc: "2.0", id: 1, method: "ping" }, `obt_${"c".repeat(43)}`),
  );
  expect(bad.headers.get("www-authenticate")).toContain(
    'error="invalid_token"',
  );
  expect(bad.headers.get("www-authenticate")).toContain("resource_metadata=");

  const batch = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      jsonrpc: "2.0",
      id: i,
      method: "ping",
    }));
  expect((await mcp(post(batch(20)))).status).toBe(200);
  expect((await mcp(post(batch(21)))).status).toBe(400);
  expect(
    (
      await mcp(
        post({
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
          params: { pad: "x".repeat(300_000) },
        }),
      )
    ).status,
  ).toBe(413);
});

test("a proposal says which page the person answers it on", async () => {
  const mcp = createMcpHandler({
    dispatch: () =>
      Response.json({ proposal: { id: "p1", status: "pending" } }),
    verify: async (token) => token === TOKEN,
    appUrl: "https://openbot.test/",
  });
  const answer = await rpc(mcp, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "propose_bot",
      arguments: { name: "Ask", instructions: "Answer." },
    },
  });
  const text = JSON.stringify(answer.result);
  expect(text).toContain("https://openbot.test/settings/proposals");
});

test("a proxy told which tools to pass through offers only those, and sends the deployment's key", async () => {
  const sent: (string | null)[] = [];
  const proxy = createTrailsProxy({
    url: "https://trails.test/mcp",
    token: "the-ingest-token",
    only: ["define_term"],
    fetch: async (_url, init) => {
      sent.push(new Headers(init?.headers).get("authorization"));
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: {
          tools: [
            { name: "search_trails", inputSchema: { type: "object" } },
            { name: "define_term", inputSchema: { type: "object" } },
          ],
        },
      });
    },
  });
  expect((await proxy.tools()).map((tool) => tool.name)).toEqual([
    "define_term",
  ]);
  expect(await proxy.owns("search_trails")).toBe(false);
  expect(sent).toEqual(["Bearer the-ingest-token"]);
});

/** A trails server that takes an outline ask, or says the repository has one. */
const outlineServer =
  (answer: string) => async (_url: string, init?: RequestInit) => {
    const message = JSON.parse(String(init?.body));
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result:
        message.method === "tools/list"
          ? {
              tools: [
                { name: "request_outline", inputSchema: { type: "object" } },
              ],
            }
          : { content: [{ type: "text", text: answer }] },
    });
  };

async function askForOutline(answer: string, outlineBot: string | undefined) {
  const sent: Array<{ url: string; body: Json }> = [];
  const mcp = createMcpHandler({
    dispatch: async (request) => {
      sent.push({
        url: request.url,
        body: request.method === "POST" ? await request.json() : null,
      });
      return Response.json({
        conversation: { id: "channel_1" },
        queued: true,
        id: "message_1",
        state: "running",
      });
    },
    verify: async () => true,
    outlineBot,
    trails: createTrailsProxy({
      url: "https://trails.test/mcp",
      fetch: outlineServer(answer),
    }),
  });
  const reply: Json = await (
    await mcp(
      post({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "request_outline", arguments: { repo: "acme/tool" } },
      }),
    )
  ).json();
  return { text: reply.result.content[0].text as string, sent };
}

test("a new ask for an outline starts the Bot that outlines, and says so", async () => {
  const { text, sent } = await askForOutline(
    "A Bot has been asked to outline acme/tool, which starts within 15 minutes: https://x",
    "agent_outliner",
  );
  expect(text).toBe(
    "A Bot has been asked to outline acme/tool, and it has been told to start now: https://x",
  );
  const message = sent.find((one) => one.url.endsWith("/messages"));
  expect(message?.body.agentId).toBe("agent_outliner");
  expect(message?.body.text).toContain("bun trails.js wanted acme/tool");
});

test("an ask the site did not take, or with no Bot named, starts nothing", async () => {
  const had = await askForOutline(
    "acme/tool has an outline: 14 areas.",
    "agent_outliner",
  );
  expect(had.sent).toHaveLength(0);
  expect(had.text).toBe("acme/tool has an outline: 14 areas.");
  const unnamed = await askForOutline(
    "A Bot has been asked to outline acme/tool, which starts within 15 minutes: https://x",
    undefined,
  );
  expect(unnamed.sent).toHaveLength(0);
  expect(unnamed.text).toContain("within 15 minutes");
});

/** The internal site's MCP server: the tools it offers its own Bot, and what it was sent. */
function internalSite() {
  const sent: { auth: string | null; method: string; name?: string }[] = [];
  const fetch = async (_url: string, init?: RequestInit) => {
    const message = JSON.parse(String(init?.body));
    sent.push({
      auth: new Headers(init?.headers).get("authorization"),
      method: message.method,
      name: message.params?.name,
    });
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result:
        message.method === "tools/list"
          ? {
              tools: [
                { name: "requests", inputSchema: { type: "object" } },
                { name: "move_request", inputSchema: { type: "object" } },
                { name: "x_bookmarks", inputSchema: { type: "object" } },
                { name: "problem_spaces", inputSchema: { type: "object" } },
                { name: "add_to_space", inputSchema: { type: "object" } },
                // Offered to the site's own Bot, and never passed on from here.
                { name: "spend", inputSchema: { type: "object" } },
                { name: "save_company_facts", inputSchema: { type: "object" } },
              ],
            }
          : { content: [{ type: "text", text: "Request 16: open" }] },
    });
  };
  return { fetch, sent };
}

const OUTSIDER = `obt_${"b".repeat(43)}`;
const REVIEWER = `obt_${"c".repeat(43)}`;

function withInternalSite(emails = "Admitted@Example.com") {
  const site = internalSite();
  const settings = internalPagesFrom({
    INTERNAL_PAGES_MCP_URL: "https://internal.test/mcp",
    INTERNAL_PAGES_MCP_TOKEN: "the-site-token",
    INTERNAL_PAGES_EMAILS: emails,
  });
  if (!settings) throw new Error("The settings were not read.");
  const mcp = createMcpHandler({
    dispatch: () => Response.json({}),
    verify: async () => true,
    pages: createInternalPages(settings, {
      fetch: site.fetch,
      resolve: async (token) =>
        token === TOKEN
          ? { userId: "admitted" }
          : token === REVIEWER
            ? { userId: "admitted", review: true }
            : { userId: "outsider" },
      emailOf: async (userId) =>
        userId === "admitted" ? "admitted@example.com" : "else@example.com",
    }),
  });
  const ask = async (body: unknown, token = TOKEN) =>
    (await (await mcp(post(body, token))).json()) as {
      result: Json;
      error?: Json;
    };
  const names = async (token = TOKEN) =>
    (
      await ask({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token)
    ).result.tools.map((tool: Json) => tool.name) as string[];
  const move = {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "move_request", arguments: { id: 16, status: "taken" } },
  };
  return { site, ask, names, move };
}

test("the internal site's request tools are offered to a person it admits, with the deployment's key and nothing of the caller's", async () => {
  const { site, ask, names, move } = withInternalSite();
  const listed = await names();
  expect(listed).toContain("requests");
  expect(listed).toContain("move_request");
  expect(listed).toContain("x_bookmarks");
  // A repository followed from here can be placed from here too.
  expect(listed).toContain("problem_spaces");
  expect(listed).toContain("add_to_space");
  // Only the request tools are passed on, whatever else the site offers its own Bot.
  expect(listed).not.toContain("spend");
  expect(listed).not.toContain("save_company_facts");
  const moved = await ask(move);
  expect(moved.result.content[0].text).toBe("Request 16: open");
  expect(site.sent.at(-1)).toEqual({
    auth: "Bearer the-site-token",
    method: "tools/call",
    name: "move_request",
  });
  // A tool the site has but this server does not pass on cannot be called through it.
  const spend = await ask({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "spend" },
  });
  expect(spend.error.message).toBe("Unknown tool: spend");
});

test("to anybody else the internal site's tools do not exist: not listed, and a call is an unknown tool that never reaches the site", async () => {
  for (const token of [OUTSIDER, REVIEWER]) {
    const { site, ask, names, move } = withInternalSite();
    expect(await names(token)).not.toContain("requests");
    expect(await names(token)).not.toContain("x_bookmarks");
    expect(await names(token)).not.toContain("add_to_space");
    const refused = await ask(move, token);
    expect(refused.error.message).toBe("Unknown tool: move_request");
    expect(site.sent.some((each) => each.method === "tools/call")).toBe(false);
  }
  // With nobody listed, nobody is admitted.
  const empty = withInternalSite("");
  expect(await empty.names()).not.toContain("requests");
});

test("the internal site's settings are both or neither", () => {
  expect(internalPagesFrom({})).toBeNull();
  expect(() =>
    internalPagesFrom({ INTERNAL_PAGES_MCP_URL: "https://internal.test/mcp" }),
  ).toThrow("must be set together");
  expect(
    internalPagesFrom({
      INTERNAL_PAGES_MCP_URL: " https://internal.test/mcp ",
      INTERNAL_PAGES_MCP_TOKEN: "t",
      INTERNAL_PAGES_EMAILS: " A@b.co , a@b.co ,,",
    }),
  ).toEqual({
    url: "https://internal.test/mcp",
    token: "t",
    emails: ["a@b.co"],
  });
});
