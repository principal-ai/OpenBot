import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  TokenProposals,
  toolsAsked,
} from "@/components/settings/token-proposals";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * A token may ask for more of a server's tools for a Bot it reaches. The card is where a person
 * agrees to the grant, so it has to name each tool, turn on only ones the server really lists
 * after asking it again, never take one away, and record what came of it for the token to read.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});

const originalFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const BOT = {
  id: "bot-a",
  name: "Ask about trails",
  title: "Answers from code trails",
  roleDescription: "Only one repository is covered.",
  visibility: "private",
  endpoint: null,
  builtIn: false,
  canManage: true,
  mine: true,
  systemOwned: false,
};

type Sent = { method: string; path: string; body: unknown };

const tool = (name: string, grantedTo: string[] = []) => ({
  serverId: "trails",
  name,
  description: `Does ${name}.`,
  inputSchema: {},
  ref: `trails/${name}`,
  effect: "read",
  destructive: false,
  grantedTo,
});

/** `late` is what the server lists only once it has been asked again. */
function serve(
  options: { asked?: string[]; late?: string[]; canManage?: boolean } = {},
) {
  const sent: Sent[] = [];
  const tools = [tool("search_trails", ["bot-a"])];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request?.url ?? String(input), "http://127.0.0.1");
      const method = (request?.method ?? init?.method ?? "GET").toUpperCase();
      const raw = request ? await request.text() : init?.body;
      const body = raw ? JSON.parse(String(raw)) : undefined;
      if (method !== "GET") sent.push({ method, path: url.pathname, body });
      if (url.pathname === "/api/delivery/proposals")
        return Response.json({
          proposals: [
            {
              id: "p1",
              kind: "bot_tools",
              payload: {
                agentId: "bot-a",
                url: "https://trails.test/mcp/",
                tools: options.asked ?? ["about_repository", "search_trails"],
              },
              createdAt: "2026-12-15T00:00:00.000Z",
            },
          ],
        });
      if (url.pathname.endsWith("/bot-a"))
        return Response.json({
          agent: { ...BOT, canManage: options.canManage ?? true },
        });
      if (url.pathname === "/api/plugins/servers/trails/refresh") {
        for (const name of options.late ?? []) tools.push(tool(name));
        return Response.json({});
      }
      if (url.pathname === "/api/plugins/grants") return Response.json({});
      if (url.pathname === "/api/plugins")
        return Response.json({
          catalogue: [],
          skills: [],
          servers: [
            {
              id: "trails",
              title: "Trails",
              url: "https://Trails.test/mcp",
              tools: [...tools],
              withdrawn: [],
            },
          ],
        });
      if (url.pathname === "/api/delivery/proposals/p1/resolve")
        return new Response(null, { status: 204 });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return sent;
}

function page() {
  const router = createRouter({
    routeTree: createRootRoute({ component: TokenProposals }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("allowing asks the server again, turns on only what the Bot lacks, and records it", async () => {
  const sent = serve({ late: ["about_repository"] });
  const view = page();
  await view.findByText("More tools for Ask about trails");
  await view.findByText(/not listed yet/);
  await view.findByText(/it can use this already/);

  fireEvent.click(view.getByRole("button", { name: "Allow these tools" }));
  const done =
    "Allowed. Ask about trails can use about_repository, search_trails on Trails.";
  await view.findByText(done);

  expect(sent.map((call) => call.path)).toEqual([
    "/api/plugins/servers/trails/refresh",
    "/api/plugins/grants",
    "/api/delivery/proposals/p1/resolve",
  ]);
  expect(sent[1]?.body).toEqual({
    kind: "mcp",
    ref: "trails/about_repository",
    agentId: "bot-a",
  });
  expect(sent[2]?.body).toEqual({
    status: "approved",
    result: { message: done, agentId: "bot-a" },
  });
});

test("a tool the server does not list is never turned on, and nothing else is either", async () => {
  const sent = serve({ asked: ["about_repository", "made_up"] });
  const view = page();
  await view.findByText("More tools for Ask about trails");
  fireEvent.click(view.getByRole("button", { name: "Allow these tools" }));
  await view.findByText(
    "Trails does not list about_repository, made_up, so nothing was changed.",
  );
  expect(sent.some((call) => call.path === "/api/plugins/grants")).toBe(false);
  expect(sent.some((call) => call.path.endsWith("/resolve"))).toBe(false);
});

test("declining changes nothing, and a Bot the person cannot change cannot be allowed", async () => {
  const sent = serve({ canManage: false });
  const view = page();
  await view.findByText(
    "You can't change this Bot, so there is nothing to allow.",
  );
  expect(
    (
      view.getByRole("button", {
        name: "Allow these tools",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Decline" }));
  await waitFor(() =>
    expect(sent.some((call) => call.path.endsWith("/p1/resolve"))).toBe(true),
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toMatchObject({ status: "declined" });
});

test("an ask is sorted into what to turn on, what the Bot has, and what the server lacks", () => {
  const server = { tools: [tool("a", ["bot-a"]), tool("b"), tool("c")] };
  const sorted = toolsAsked(server as never, "bot-a", ["a", "b", "b", "x"]);
  expect(sorted.add.map((each) => each.ref)).toEqual(["trails/b"]);
  expect(sorted.has).toEqual(["a"]);
  expect(sorted.missing).toEqual(["x"]);
  expect(toolsAsked(undefined, "bot-a", ["a"]).missing).toEqual(["a"]);
});
