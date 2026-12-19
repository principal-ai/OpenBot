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
 * A token may ask to change the model a Bot runs on. The card is where a person agrees to it, so
 * it has to show the model the Bot has now beside the asked one by the names the picker uses,
 * save only the model through the Bot's own save, and offer no save for a model that is not
 * offered here or a Bot that chooses its own.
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

function serve(bot: typeof BOT, asked: string | null = "claude-haiku-5-5") {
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
              kind: "bot_model",
              payload: { agentId: "bot-a", model: asked },
              createdAt: "2026-12-19T00:00:00.000Z",
            },
          ],
        });
      if (url.pathname === "/api/models")
        return Response.json({
          provider: "openai",
          source: "gateway",
          exposure: "allowed",
          default: "deepseek-v4.1-flash",
          choosable: true,
          models: [
            { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
            { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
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

const saveButton = (view: ReturnType<typeof page>) =>
  view.getByRole("button", { name: "Save model" }) as HTMLButtonElement;

test("the card shows the Bot's model beside the asked one, and Save changes only the model", async () => {
  const sent = serve(BOT);
  const view = page();
  await view.findByText("New model for Principal Bot");
  await view.findByText("Default (DeepSeek V4.1 Flash)");
  expect(view.getByText("Claude Haiku 5.5")).toBeTruthy();

  await waitFor(() => expect(saveButton(view).disabled).toBe(false));
  fireEvent.click(saveButton(view));
  await view.findByText("Saved. Principal Bot runs on Claude Haiku 5.5.");

  const saved = sent.find((call) => call.path.endsWith("/bot-a"));
  expect(saved?.body).toMatchObject({
    name: "Principal Bot",
    roleDescription: "Answers questions.",
    model: "claude-haiku-5-5",
  });
  expect(sent.find((call) => call.path.endsWith("/p1/resolve"))?.body).toEqual({
    status: "approved",
    result: {
      message: "Saved. Principal Bot runs on Claude Haiku 5.5.",
      agentId: "bot-a",
    },
  });
});

test("asking for the default takes the Bot's own model away", async () => {
  const sent = serve({ ...BOT, model: "claude-haiku-5-5" }, null);
  const view = page();
  await view.findByText("Default (DeepSeek V4.1 Flash)");
  await waitFor(() => expect(saveButton(view).disabled).toBe(false));
  fireEvent.click(saveButton(view));
  await view.findByText(
    "Saved. Principal Bot runs on Default (DeepSeek V4.1 Flash).",
  );
  expect(sent.find((call) => call.path.endsWith("/bot-a"))?.body).toMatchObject(
    { model: "" },
  );
});

test("a model that is not offered here cannot be saved, and the card says who can allow it", async () => {
  serve(BOT, "gpt-nobody");
  const view = page();
  await view.findByText(/That model isn't offered here/);
  expect(view.getByText(/An admin can allow it/)).toBeTruthy();
  expect(saveButton(view).disabled).toBe(true);
});

test("a Bot that chooses its own model cannot be saved, and declining changes nothing", async () => {
  const sent = serve({ ...BOT, runsOnOpenBotModel: false });
  const view = page();
  await view.findByText(
    "This Bot runs somewhere else and chooses its own model.",
  );
  expect(saveButton(view).disabled).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Decline" }));
  await waitFor(() =>
    expect(sent.some((call) => call.path.endsWith("/p1/resolve"))).toBe(true),
  );
  expect(sent.some((call) => call.path.endsWith("/bot-a"))).toBe(false);
});
