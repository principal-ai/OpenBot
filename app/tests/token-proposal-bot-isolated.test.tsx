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
import { TokenProposals } from "@/components/settings/token-proposals";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * A token may ask to turn Isolated on or off for a Bot. The card is where a person agrees to it, so
 * it has to show where the Bot runs now beside what was asked, save only the switch through the
 * Bot's own save, and offer no save where the Bot's Setup row would offer none.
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
  name: "Trail Builder",
  title: "Builds trails",
  roleDescription: "Builds trails.",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  canManage: true,
  mine: true,
  systemOwned: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
};

type Sent = { method: string; path: string; body: unknown };

function serve(
  bot: typeof BOT,
  options: { asked?: boolean; available?: boolean; allowed?: boolean } = {},
) {
  const { asked = true, available = true, allowed = true } = options;
  const sent: Sent[] = [];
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
              kind: "bot_isolated",
              payload: { agentId: "bot-a", isolated: asked },
              createdAt: "2026-12-20T00:00:00.000Z",
            },
          ],
        });
      if (url.pathname === "/api/agents/capabilities")
        return Response.json({
          capabilities: { isolationAvailable: available },
        });
      if (url.pathname === "/api/admin/enterprise/me")
        return Response.json({
          capabilities: { isolatedComputers: allowed },
          enforced: true,
        });
      if (url.pathname.endsWith("/bot-a"))
        return Response.json({
          agent: method === "GET" ? bot : { ...bot, ...(body as object) },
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

const button = (view: ReturnType<typeof page>, name: string) =>
  view.getByRole("button", { name }) as HTMLButtonElement;

test("the card shows where the Bot runs beside what was asked, and saving changes only the switch", async () => {
  const sent = serve(BOT);
  const view = page();
  await view.findByText("Turn on Isolated for Trail Builder?");
  await view.findByText("Your computer, alongside your other Bots");
  expect(view.getByText("Its own computer")).toBeTruthy();

  await waitFor(() =>
    expect(button(view, "Turn on Isolated").disabled).toBe(false),
  );
  fireEvent.click(button(view, "Turn on Isolated"));
  await view.findByText("Saved. Trail Builder runs in its own computer.");

  const saved = sent.find((call) => call.path.endsWith("/bot-a"));
  expect(saved?.body).toMatchObject({
    name: "Trail Builder",
    roleDescription: "Builds trails.",
    isolated: true,
  });
  expect(saved?.body).not.toHaveProperty("model");
  expect(sent.find((call) => call.path.endsWith("/p1/resolve"))?.body).toEqual({
    status: "approved",
    result: {
      message: "Saved. Trail Builder runs in its own computer.",
      agentId: "bot-a",
    },
  });
});

test("taking a Bot's own computer away is saved even where no new one could be made", async () => {
  const sent = serve(
    { ...BOT, isolated: true, isolationActive: true },
    { asked: false, available: false, allowed: false },
  );
  const view = page();
  await view.findByText("Turn off Isolated for Trail Builder?");
  await waitFor(() =>
    expect(button(view, "Turn off Isolated").disabled).toBe(false),
  );
  fireEvent.click(button(view, "Turn off Isolated"));
  await view.findByText("Saved. Trail Builder runs on your computer.");
  expect(sent.find((call) => call.path.endsWith("/bot-a"))?.body).toMatchObject(
    { isolated: false },
  );
});

test("a deployment that cannot make a second computer offers no save, and says so", async () => {
  serve(BOT, { available: false });
  const view = page();
  await view.findByText(
    "This Principal AI can't give a Bot a computer of its own.",
  );
  expect(button(view, "Turn on Isolated").disabled).toBe(true);
});

test("a person whose admin turned Isolated Bots off is told so and cannot save", async () => {
  serve(BOT, { allowed: false });
  const view = page();
  await view.findByText("Your admin turned off Isolated Bots for you.");
  expect(button(view, "Turn on Isolated").disabled).toBe(true);
});

test("a Bot that already has what was asked cannot be saved, and declining changes nothing", async () => {
  const sent = serve({ ...BOT, isolated: true, isolationActive: true });
  const view = page();
  await view.findByText("It already has a computer of its own.");
  expect(button(view, "Turn on Isolated").disabled).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Decline" }));
  await waitFor(() =>
    expect(sent.some((call) => call.path.endsWith("/p1/resolve"))).toBe(true),
  );
  expect(sent.some((call) => call.path.endsWith("/bot-a"))).toBe(false);
});
