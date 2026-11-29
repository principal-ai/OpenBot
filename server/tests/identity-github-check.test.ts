import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { GithubOAuthError } from "../src/identity/github-oauth";
import { GithubLinkRequiredError } from "../src/identity/github-token";
import { identityRoutes } from "../src/identity/routes";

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

function routes(tokenFor?: (userId: string) => Promise<string>) {
  return identityRoutes(
    signedIn,
    {
      identitiesFor: async () => [],
      unlink: async () => false,
      issueChallenge: async () => ({ code: "c", expiresAt: new Date() }),
    } as never,
    undefined,
    tokenFor ? { githubTokens: { tokenFor } } : {},
  );
}

test("the check is not offered where GitHub cannot be connected", async () => {
  const response = await routes().request("/github/check");
  expect(response.status).toBe(404);
});

test("a person whose GitHub works is told so and never sees the token", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ id: 7, login: "dana" }),
    )) as unknown as typeof fetch;
  try {
    const response = await routes(async () => "secret-token").request(
      "/github/check",
    );
    expect(await response.json()).toEqual({ connected: true, login: "dana" });
  } finally {
    globalThis.fetch = original;
  }
});

test("a person who has to connect again is told which case it is", async () => {
  const response = await routes(async () => {
    throw new GithubLinkRequiredError("reconnect");
  }).request("/github/check");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    connected: false,
    reason: "reconnect",
  });
});

test("GitHub being unreachable is an error, not a disconnect", async () => {
  const response = await routes(async () => {
    throw new GithubOAuthError("GitHub could not be reached");
  }).request("/github/check");
  expect(response.status).toBe(502);
  const body = (await response.json()) as { error: string; code: string };
  expect(body.code).toBe("github_unavailable");
  expect(JSON.stringify(body)).not.toContain("reached");
});
