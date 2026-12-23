import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PluginPage } from "@/components/manage/plugin-page";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  type PluginServer,
  type PluginsPage,
  pluginKeys,
} from "@/lib/plugins/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * A server that is already here is given a new token. Save used to close the dialog and send
 * nothing, so a rotated key never reached the Bots that use the server.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A server added by its address, holding the one token the deployment reaches it with. */
const pagesServer = {
  id: "internal-pages",
  title: "Internal pages",
  vendor: "internal.example.com",
  url: "https://internal.example.com/mcp",
  summary: "",
  docsUrl: "",
  provenance: "custom",
  hasCredential: true,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me",
  dynamicClient: false,
  authScheme: null,
  tools: [],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
} as unknown as PluginServer;

const page = {
  catalogue: [],
  servers: [pagesServer],
  skills: [],
  botsMayCallBack: true,
  redirectUri: null,
  composioConfigured: true,
  provider: "composio",
  authorizesPerAction: false,
} as unknown as PluginsPage;

/** Every write the page sends, in order, with what it sent. */
const writes: { call: string; body: unknown }[] = [];
const originalFetch = global.fetch;
beforeEach(() => {
  writes.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0];
      if (init?.method && init.method !== "GET") {
        writes.push({
          call: `${init.method} ${path}`,
          body: init.body ? JSON.parse(String(init.body)) : null,
        });
        if (path === "/api/admin/credentials")
          return Response.json({ credential: { id: "credential-new" } });
        return Response.json({ ok: true });
      }
      if (path === "/api/plugins") return Response.json(page);
      if (path === "/api/plugins/connections")
        return Response.json({ connections: [] });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(pluginKeys.page(), page);
  client.setQueryData(pluginKeys.connections(), { connections: [] });
  client.setQueryData(agentKeys.list(false), []);
  client.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <PluginPage pluginKey="internal-pages" />,
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a new token for a server that is already here is stored, and the server pointed at it", async () => {
  const view = draw();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: /Access token/ }));
  await user.type(await view.findByLabelText("Access token"), " a-new-key ");
  await user.click(view.getByRole("button", { name: "Save" }));

  await waitFor(() =>
    expect(writes.map((write) => write.call)).toEqual([
      "POST /api/admin/credentials",
      "POST /api/plugins/servers/custom",
    ]),
  );
  expect(writes[0]?.body).toMatchObject({
    kind: "mcp",
    provider: "internal-pages",
    keyId: "mcp-internal-pages",
    plaintext: "a-new-key",
  });
  expect(writes[1]?.body).toEqual({
    id: "internal-pages",
    title: "Internal pages",
    url: "https://internal.example.com/mcp",
    credentialId: "credential-new",
  });
});

test("saving with nothing typed sends nothing", async () => {
  const view = draw();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: /Access token/ }));
  await view.findByLabelText("Access token");
  await user.click(view.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(view.queryByLabelText("Access token")).toBeNull());
  expect(writes).toEqual([]);
});
