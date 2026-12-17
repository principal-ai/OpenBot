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
import userEvent from "@testing-library/user-event";
import {
  audienceAsked,
  TokenProposals,
} from "@/components/settings/token-proposals";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * Two asks a token could not make before. Publishing a Bot: the card names everybody, shows who it
 * is published to now, and publishes through the Bot page's own call. A server that answers only to
 * a key: the person types the key on the card and it goes with their press, never in the proposal,
 * and only an admin is offered the field.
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
  name: "Internal Pages",
  title: "Answers from the internal pages",
  roleDescription: "Reads the internal pages.",
  visibility: "private",
  endpoint: null,
  builtIn: false,
  canManage: true,
  mine: true,
  systemOwned: false,
};

type Sent = { method: string; path: string; body: unknown };

function serve(options: {
  proposal: Record<string, unknown>;
  role?: "admin" | "user";
  publishable?: boolean;
  published?: Record<string, unknown>;
  /** The server refuses to be added without a key. */
  keyed?: boolean;
}) {
  const sent: Sent[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request?.url ?? String(input), "http://127.0.0.1");
      const method = (request?.method ?? init?.method ?? "GET").toUpperCase();
      const raw = request ? await request.text() : init?.body;
      const body = raw ? JSON.parse(String(raw)) : undefined;
      if (method !== "GET") sent.push({ method, path: url.pathname, body });
      const path = url.pathname;
      if (path === "/api/delivery/proposals")
        return Response.json({
          proposals: [
            {
              id: "p1",
              createdAt: "2026-12-16T00:00:00.000Z",
              ...options.proposal,
            },
          ],
        });
      if (path === "/api/delivery/proposals/p1/resolve")
        return new Response(null, { status: 204 });
      if (path === "/api/team-bots" && method === "GET")
        return Response.json({
          teamBots: options.published ? [options.published] : [],
          publishable: options.publishable === false ? [] : [{ id: "bot-a" }],
        });
      if (path === "/api/team-bots/bot-a/publication") return Response.json({});
      if (path.startsWith("/api/approvals/shared-use"))
        return Response.json({ apps: [], pending: [], requests: [] });
      if (path === "/api/plugins/servers/by-url") {
        const token = (body as { token?: string }).token;
        if (options.keyed && !token)
          return Response.json(
            { error: "This server needs a key.", code: "needs-key" },
            { status: 400 },
          );
        return Response.json({
          server: { id: "internal-pages", title: "Internal pages", tools: [] },
        });
      }
      if (path === "/api/plugins")
        return Response.json({ catalogue: [], skills: [], servers: [] });
      if (path.endsWith("/bot-a")) return Response.json({ agent: BOT });
      if (path.includes("/auth/") || path.endsWith("/me"))
        return Response.json({
          user: { id: "u1", email: "me@example.test", role: options.role },
          id: "u1",
          email: "me@example.test",
          role: options.role ?? "admin",
        });
      if (path.includes("capabilities"))
        return Response.json({ edition: "team" });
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

const PEOPLE = {
  kind: "bot_audience",
  payload: {
    agentId: "bot-a",
    audience: "people",
    emails: ["a@example.test", "b@example.test"],
    groups: ["finance"],
  },
};

test("an ask to publish names everybody and is one line", () => {
  expect(audienceAsked({ agentId: "bot-a", audience: "team" })).toBe(
    "The whole team",
  );
  expect(
    audienceAsked({
      agentId: "bot-a",
      audience: "people",
      emails: ["a@example.test"],
      groups: ["finance"],
    }),
  ).toBe("a@example.test, group finance");
});

test("publishing shows who it is published to now, publishes to exactly who was named, and records it", async () => {
  const sent = serve({ proposal: PEOPLE });
  const view = page();
  await view.findByText("Publish Internal Pages");
  await view.findByText("Not published");
  await view.findByText("a@example.test, b@example.test, group finance");

  fireEvent.click(view.getByRole("button", { name: "Publish" }));
  const done =
    "Published. Internal Pages is published to a@example.test, b@example.test, group finance.";
  await view.findByText(done);

  expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
    "PUT /api/team-bots/bot-a/publication",
    "POST /api/delivery/proposals/p1/resolve",
  ]);
  expect(sent[0]?.body).toEqual({
    audience: "people",
    emails: ["a@example.test", "b@example.test"],
    groups: ["finance"],
  });
  expect(sent[1]?.body).toEqual({
    status: "approved",
    result: { message: done, agentId: "bot-a" },
  });
});

test("a Bot the person may not publish cannot be published from the card", async () => {
  const sent = serve({ proposal: PEOPLE, publishable: false });
  const view = page();
  await view.findByText(
    "You can't publish this Bot, so there is nothing to change.",
  );
  expect(
    (view.getByRole("button", { name: "Publish" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Decline" }));
  await view.findByText("You didn't publish this Bot.");
  expect(sent.map((call) => call.path)).toEqual([
    "/api/delivery/proposals/p1/resolve",
  ]);
});

const SERVER = {
  kind: "mcp_server",
  payload: { title: "Internal pages", url: "https://internal.test/mcp" },
};

test("a server said to need a key asks an admin for it, and the key goes only with the press", async () => {
  const sent = serve({
    proposal: { ...SERVER, payload: { ...SERVER.payload, needsKey: true } },
    keyed: true,
    role: "admin",
  });
  const view = page();
  const field = await view.findByLabelText("Key for Internal pages");
  await userEvent.setup({ document }).type(field, "  secret-key  ");
  fireEvent.click(view.getByRole("button", { name: "Add server" }));
  await view.findByText("Added.");
  expect(sent[0]).toEqual({
    method: "POST",
    path: "/api/plugins/servers/by-url",
    body: {
      title: "Internal pages",
      url: "https://internal.test/mcp",
      token: "secret-key",
    },
  });
  // What the token reads back never holds the key.
  expect(JSON.stringify(sent[1]?.body)).not.toContain("secret-key");
});

test("a server that turns out to need a key says so and then offers the field", async () => {
  const sent = serve({ proposal: SERVER, keyed: true, role: "admin" });
  const view = page();
  await view.findByText("Add Internal pages");
  expect(view.queryByLabelText("Key for Internal pages")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Add server" }));
  await view.findByText(
    "This server needs a key. Enter it, then add the server again.",
  );
  await userEvent
    .setup({ document })
    .type(view.getByLabelText("Key for Internal pages"), "secret-key");
  fireEvent.click(view.getByRole("button", { name: "Add server" }));
  await view.findByText("Added.");
  expect(sent.filter((call) => call.path.endsWith("/resolve"))).toHaveLength(1);
});

test("somebody who is not an admin is offered no key field, and told who can add it", async () => {
  serve({
    proposal: { ...SERVER, payload: { ...SERVER.payload, needsKey: true } },
    keyed: true,
    role: "user",
  });
  const view = page();
  await view.findByText(
    "This server needs a key, and only an admin can add one. Ask an admin to add it.",
  );
  await waitFor(() =>
    expect(view.queryByLabelText("Key for Internal pages")).toBeNull(),
  );
});
