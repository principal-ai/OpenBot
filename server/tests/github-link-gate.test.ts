import { expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createGithubLinkGate } from "../src/identity/github-gate";
import type { IdentityLink } from "../src/identity/types";

const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: "person",
    email: "p@example.com",
    role: "user",
  } as never);
  await next();
};
const signedOut: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
) => context.json({ error: "Sign in." }, 401);

const github = (overrides: Partial<IdentityLink> = {}): IdentityLink => ({
  id: "l",
  provider: "github",
  realm: "github.com",
  subject: "1",
  userId: "person",
  handle: "dana",
  verifiedBy: "oauth",
  credentialId: "c",
  status: "active",
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

function app(options: {
  required?: boolean;
  links?: IdentityLink[] | Error;
  requireUser?: MiddlewareHandler<{ Variables: AppVariables }>;
}) {
  const asked: string[] = [];
  const server = new Hono<{ Variables: AppVariables }>();
  server.use(
    "/api/*",
    createGithubLinkGate({
      required: options.required ?? true,
      requireUser: options.requireUser ?? signedIn,
      identity: {
        identitiesFor: async (id) => {
          asked.push(id);
          if (options.links instanceof Error) throw options.links;
          return options.links ?? [];
        },
      },
    }),
  );
  server.all("*", (context) => context.json({ reached: true }));
  return { server, asked };
}

const run = { method: "POST" };
const RUN = "/api/copilotkit/agent/bot/run";

test("a run without a connected GitHub account is refused with the next step", async () => {
  const { server } = app({ links: [] });
  const response = await server.request(RUN, run);
  expect(response.status).toBe(403);
  const body = (await response.json()) as {
    error: string;
    code: string;
    reason: string;
  };
  expect(body.code).toBe("github_link_required");
  expect(body.reason).toBe("not-connected");
  expect(body.error).toContain("Connections");
});

test("a run with a connected GitHub account goes through", async () => {
  const { server } = app({ links: [github()] });
  expect(await (await server.request(RUN, run)).json()).toEqual({
    reached: true,
  });
});

test("a connection that needs reconnecting is refused as a reconnect", async () => {
  const { server } = app({ links: [github({ status: "needs_reconnect" })] });
  const response = await server.request(RUN, run);
  expect(response.status).toBe(403);
  expect(((await response.json()) as { reason: string }).reason).toBe(
    "reconnect",
  );
});

test("a Slack link alone does not count", async () => {
  const { server } = app({ links: [github({ provider: "slack" })] });
  expect((await server.request(RUN, run)).status).toBe(403);
});

test("requests that do not start a run pass without a lookup, so the Connections page still loads", async () => {
  const { server, asked } = app({ links: [] });
  for (const [method, path] of [
    ["GET", "/api/identity"],
    ["POST", "/api/identity/github/connect"],
    ["GET", "/api/copilotkit/info"],
    ["GET", RUN],
    ["POST", "/api/copilotkit/agent/bot/connect"],
  ] as const) {
    expect((await server.request(path, { method })).status).toBe(200);
  }
  expect(asked).toHaveLength(0);
});

test("a path the runtime would still route as a run is checked too", async () => {
  const { server } = app({ links: [] });
  expect(
    (await server.request("/api/copilotkit/x/agent/bot/run", run)).status,
  ).toBe(403);
});

test("the gate does nothing unless the deployment turns it on", async () => {
  const { server, asked } = app({ required: false, links: [] });
  expect((await server.request(RUN, run)).status).toBe(200);
  expect(asked).toHaveLength(0);
});

test("when the connection cannot be read, nothing runs", async () => {
  const { server } = app({ links: new Error("database down") });
  const response = await server.request(RUN, run);
  expect(response.status).toBe(503);
  expect(((await response.json()) as { code: string }).code).toBe(
    "github_link_unavailable",
  );
});

test("a request that is not signed in gets the sign-in answer, not the GitHub one", async () => {
  const { server } = app({ links: [], requireUser: signedOut });
  expect((await server.request(RUN, run)).status).toBe(401);
});
