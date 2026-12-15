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
  instructionsEdit,
  TokenProposals,
} from "@/components/settings/token-proposals";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * A token may ask for new instructions for a Bot it reaches. The card is where a person agrees to
 * replace a Bot's whole text, so it has to show what the Bot says now beside what was asked, save
 * only the instructions, and record what came of it for the token to read.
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

function serve(bot: typeof BOT) {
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
              kind: "bot_edit",
              payload: {
                agentId: "bot-a",
                roleDescription: "Many repositories are covered.",
              },
              createdAt: "2026-12-12T00:00:00.000Z",
            },
          ],
        });
      if (url.pathname.endsWith("/bot-a"))
        // Today's server answers Bots under `agent` (see lib/api/served-today.ts).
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

test("the card shows the Bot's instructions beside the asked ones, and Save changes only them", async () => {
  const sent = serve(BOT);
  const view = page();
  await view.findByText("New instructions for Ask about trails");
  expect(view.getByText("Only one repository is covered.")).toBeTruthy();
  expect(view.getByText("Many repositories are covered.")).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Save instructions" }));
  await view.findByText("Saved. Ask about trails has the new instructions.");

  const saved = sent.find((call) => call.path.endsWith("/bot-a"));
  expect(saved?.body).toMatchObject({
    name: "Ask about trails",
    title: "Answers from code trails",
    visibility: "private",
    roleDescription: "Many repositories are covered.",
  });
  const answered = sent.find((call) => call.path.endsWith("/p1/resolve"));
  expect(answered?.body).toEqual({
    status: "approved",
    result: {
      message: "Saved. Ask about trails has the new instructions.",
      agentId: "bot-a",
    },
  });
});

test("declining changes nothing on the Bot, and a Bot the person cannot change cannot be saved", async () => {
  const sent = serve({ ...BOT, canManage: false });
  const view = page();
  await view.findByText(
    "You can't change this Bot, so there is nothing to save.",
  );
  expect(
    (
      view.getByRole("button", {
        name: "Save instructions",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);

  fireEvent.click(view.getByRole("button", { name: "Decline" }));
  await waitFor(() =>
    expect(sent.some((call) => call.path.endsWith("/p1/resolve"))).toBe(true),
  );
  expect(sent.some((call) => call.path.endsWith("/bot-a"))).toBe(false);
  expect(sent[0]?.body).toMatchObject({ status: "declined" });
});

/*
 * Asked-for instructions replace whichever text the Bot is told. A Bot with instructions of its
 * own has those replaced. A Bot that runs on what it does has that replaced when the new text is
 * short enough to show people, and otherwise keeps it and is given the new text as instructions.
 */
test("asked-for instructions go where the Bot's instructions are", () => {
  const long = "Cover every repository. ".repeat(60).trim();
  expect(long.length).toBeGreaterThan(1000);
  const plain = { roleDescription: "Only one repository is covered." };

  expect(
    instructionsEdit(
      { agentId: "bot-a", instructions: "Cover them all." },
      plain,
    ),
  ).toEqual({
    patch: { roleDescription: "Cover them all." },
    now: "Only one repository is covered.",
  });
  expect(
    instructionsEdit({ agentId: "bot-a", instructions: long }, plain),
  ).toEqual({ patch: { instructions: long }, now: "", added: true });
  expect(
    instructionsEdit(
      { agentId: "bot-a", instructions: "Cover them all." },
      { ...plain, instructions: "Cite the trail." },
    ),
  ).toEqual({
    patch: { instructions: "Cover them all." },
    now: "Cite the trail.",
  });
  // The older ask names what it does, and still replaces exactly that.
  expect(
    instructionsEdit(
      { agentId: "bot-a", roleDescription: "Many are covered." },
      { ...plain, instructions: "Cite the trail." },
    ),
  ).toEqual({
    patch: { roleDescription: "Many are covered." },
    now: "Only one repository is covered.",
  });
});
