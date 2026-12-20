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
import { BROWSER_OFF, BROWSER_ON } from "@/lib/agents/browser";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * A token may ask to take a Bot's browser away, or to give it back. The card is where a person
 * agrees to it, so it has to show what the Bot has now beside what was asked, save only the switch
 * through the Bot's own save, and offer no save for a Bot the person could not change on its page.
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
  browser: true,
  isolationActive: false,
  isolationOffReason: null,
};

type Sent = { method: string; path: string; body: unknown };

function serve(bot: typeof BOT, asked = false) {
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
              kind: "bot_browser",
              payload: { agentId: "bot-a", browser: asked },
              createdAt: "2026-12-20T00:00:00.000Z",
            },
          ],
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

test("the card shows what the Bot has beside what was asked, and saving changes only the switch", async () => {
  const sent = serve(BOT);
  const view = page();
  await view.findByText("Turn off Browser for Trail Builder?");
  await view.findByText(BROWSER_ON);
  expect(view.getByText(BROWSER_OFF)).toBeTruthy();

  await waitFor(() =>
    expect(button(view, "Turn off Browser").disabled).toBe(false),
  );
  fireEvent.click(button(view, "Turn off Browser"));
  await view.findByText("Saved. Trail Builder has no browser.");

  const saved = sent.find((call) => call.path.endsWith("/bot-a"));
  expect(saved?.body).toMatchObject({
    name: "Trail Builder",
    roleDescription: "Builds trails.",
    browser: false,
  });
  expect(saved?.body).not.toHaveProperty("isolated");
  expect(saved?.body).not.toHaveProperty("model");
  expect(sent.find((call) => call.path.endsWith("/p1/resolve"))?.body).toEqual({
    status: "approved",
    result: {
      message: "Saved. Trail Builder has no browser.",
      agentId: "bot-a",
    },
  });
});

test("giving the browser back is saved the same way", async () => {
  const sent = serve({ ...BOT, browser: false }, true);
  const view = page();
  await view.findByText("Turn on Browser for Trail Builder?");
  await waitFor(() =>
    expect(button(view, "Turn on Browser").disabled).toBe(false),
  );
  fireEvent.click(button(view, "Turn on Browser"));
  await view.findByText("Saved. Trail Builder has its browser.");
  expect(sent.find((call) => call.path.endsWith("/bot-a"))?.body).toMatchObject(
    { browser: true },
  );
});

test("a Bot already as asked, or one the person can't change, offers no save", async () => {
  serve({ ...BOT, browser: false });
  const same = page();
  await same.findByText("It already has no browser.");
  expect(button(same, "Turn off Browser").disabled).toBe(true);
  cleanup();
  queryClient.clear();

  serve({ ...BOT, canManage: false });
  const theirs = page();
  await theirs.findByText(
    "You can't change this Bot, so there is nothing to save.",
  );
  expect(button(theirs, "Turn off Browser").disabled).toBe(true);
});

test("declining changes nothing and says so", async () => {
  const sent = serve(BOT);
  const view = page();
  await view.findByText("Turn off Browser for Trail Builder?");
  fireEvent.click(button(view, "Decline"));
  await view.findByText("You didn't change this Bot's browser.");
  expect(sent.some((call) => call.path.endsWith("/bot-a"))).toBe(false);
  expect(sent.find((call) => call.path.endsWith("/p1/resolve"))?.body).toEqual({
    status: "declined",
    result: {
      message: "You didn't change this Bot's browser.",
      agentId: "bot-a",
    },
  });
});
