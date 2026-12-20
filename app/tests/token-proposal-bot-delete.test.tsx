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
 * A token may ask to delete a Bot. The card is where a person agrees to it, so it has to name the
 * Bot and say it cannot be undone, delete through the Bot's own delete, and offer no delete to
 * somebody who could not delete it on its page or for a Bot that is already gone.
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
  name: "Principal Bot",
  title: "Answers",
  roleDescription: "Answers questions.",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  canManage: true,
  mine: true,
  systemOwned: false,
  runsOnOpenBotModel: true,
  model: null as string | null,
};

type Sent = { method: string; path: string; body: unknown };

function serve(bot: typeof BOT | null) {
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
              kind: "bot_delete",
              payload: { agentId: "bot-a" },
              createdAt: "2026-12-19T00:00:00.000Z",
            },
          ],
        });
      if (url.pathname.endsWith("/bot-a")) {
        if (!bot)
          return Response.json({ error: "No such Bot." }, { status: 404 });
        if (method === "DELETE") return new Response(null, { status: 204 });
        return Response.json({ agent: bot });
      }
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

const deleteButton = (view: ReturnType<typeof page>) =>
  view.getByRole("button", { name: "Delete Bot" }) as HTMLButtonElement;
const resolved = (sent: Sent[]) =>
  sent.find((call) => call.path.endsWith("/p1/resolve"))?.body;

test("the card names the Bot and says it cannot be undone, and Delete Bot deletes it", async () => {
  const sent = serve(BOT);
  const view = page();
  await view.findByText("Delete Principal Bot?");
  expect(view.getByText("Answers questions.")).toBeTruthy();
  expect(view.getByText(/You can't undo this\./)).toBeTruthy();

  await waitFor(() => expect(deleteButton(view).disabled).toBe(false));
  fireEvent.click(deleteButton(view));
  await view.findByText("Deleted Principal Bot.");

  expect(
    sent.some(
      (call) => call.method === "DELETE" && call.path.endsWith("/bot-a"),
    ),
  ).toBe(true);
  expect(resolved(sent)).toEqual({
    status: "approved",
    result: { message: "Deleted Principal Bot.", agentId: "bot-a" },
  });
});

test("declining keeps the Bot", async () => {
  const sent = serve(BOT);
  const view = page();
  await view.findByText("Delete Principal Bot?");
  fireEvent.click(view.getByRole("button", { name: "Decline" }));
  await view.findByText("You kept this Bot.");
  expect(sent.some((call) => call.method === "DELETE")).toBe(false);
  expect(resolved(sent)).toMatchObject({ status: "declined" });
});

test("somebody who cannot manage the Bot is offered no delete", async () => {
  const sent = serve({ ...BOT, canManage: false });
  const view = page();
  await view.findByText(/You can't delete this Bot/);
  expect(deleteButton(view).disabled).toBe(true);
  expect(sent.some((call) => call.method === "DELETE")).toBe(false);
});

test("a Bot that is already gone can only be put away", async () => {
  const sent = serve(null);
  const view = page();
  await view.findByText(/It may already be deleted/);
  expect(deleteButton(view).disabled).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(resolved(sent)).toMatchObject({ status: "declined" }),
  );
  expect(sent.some((call) => call.method === "DELETE")).toBe(false);
});
