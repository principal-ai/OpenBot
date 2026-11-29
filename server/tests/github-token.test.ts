import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret } from "../src/credentials";
import {
  GithubGrantEndedError,
  GithubOAuthError,
  refreshGithubTokens,
} from "../src/identity/github-oauth";
import {
  createGithubTokenService,
  GithubLinkRequiredError,
  type GithubTokenVault,
} from "../src/identity/github-token";
import type { IdentityLink } from "../src/identity/types";

const key = randomBytes(32).toString("base64");
const NOW = new Date("2026-11-29T12:00:00Z");
const iso = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const HOUR = 3_600_000;

type Tokens = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  refreshTokenExpiresAt: string | null;
};

function githubLink(overrides: Partial<IdentityLink> = {}): IdentityLink {
  return {
    id: "link-1",
    provider: "github",
    realm: "github.com",
    subject: "42",
    userId: "person",
    handle: "dana",
    verifiedBy: "oauth",
    credentialId: "cred-1",
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** A vault that behaves like the real one: one secret, a lock that runs one request at a time. */
async function fixture(
  stored: Tokens | null,
  links: IdentityLink[] = [githubLink()],
) {
  let secret: string | null = stored
    ? await encryptSecret(key, JSON.stringify(stored))
    : null;
  const calls = {
    spent: 0,
    revoked: [] as string[],
    reconnect: [] as string[],
    fetched: [] as unknown[],
  };
  let queue: Promise<unknown> = Promise.resolve();
  const vault: GithubTokenVault = {
    read: async () => secret,
    spend: (_id, work) => {
      calls.spent++;
      const run = queue.then(() =>
        work(
          secret
            ? {
                encryptedValue: secret,
                rewrite: async (next) => {
                  secret = next;
                },
              }
            : null,
        ),
      );
      queue = run.catch(() => undefined);
      return run;
    },
    revoke: async (id) => {
      calls.revoked.push(id);
      secret = null;
    },
  };
  const respond = (body: unknown, status = 200) =>
    (async (_url, init) => {
      calls.fetched.push(JSON.parse(String((init as RequestInit).body)));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  const service = (fetchImpl: typeof fetch) =>
    createGithubTokenService({
      clientId: "client",
      clientSecret: "shh",
      encryptionKey: key,
      links: {
        identitiesFor: async () => links,
        markNeedsReconnect: async (id) => {
          calls.reconnect.push(id);
        },
      },
      vault,
      fetchImpl,
      now: () => NOW,
    });
  return {
    calls,
    service,
    respond,
    current: async () =>
      secret ? (JSON.parse(await decryptSecret(key, secret)) as Tokens) : null,
  };
}

const renewedBody = {
  access_token: "new-access",
  refresh_token: "new-refresh",
  expires_in: 8 * 3600,
  refresh_token_expires_in: 180 * 24 * 3600,
};

test("a person who has not connected GitHub is asked to", async () => {
  const f = await fixture(null, []);
  const error = await f
    .service(f.respond({}))
    .tokenFor("person")
    .catch((e) => e);
  expect(error).toBeInstanceOf(GithubLinkRequiredError);
  expect(error.reason).toBe("not-connected");
});

test("a connection marked for reconnecting is not used", async () => {
  const f = await fixture(null, [githubLink({ status: "needs_reconnect" })]);
  const error = await f
    .service(f.respond({}))
    .tokenFor("person")
    .catch((e) => e);
  expect(error.reason).toBe("reconnect");
  expect(f.calls.fetched).toHaveLength(0);
});

test("a token that has not run out is returned without asking GitHub or taking the lock", async () => {
  const f = await fixture({
    accessToken: "good",
    refreshToken: "r",
    expiresAt: iso(HOUR),
    refreshTokenExpiresAt: iso(100 * HOUR),
  });
  expect(await f.service(f.respond({})).tokenFor("person")).toBe("good");
  expect(f.calls.fetched).toHaveLength(0);
  expect(f.calls.spent).toBe(0);
});

test("a token with no expiry is returned as it is", async () => {
  const f = await fixture({
    accessToken: "forever",
    refreshToken: null,
    expiresAt: null,
    refreshTokenExpiresAt: null,
  });
  expect(await f.service(f.respond({})).tokenFor("person")).toBe("forever");
});

test("a token inside the last minute is renewed before it can fail mid-request", async () => {
  const f = await fixture({
    accessToken: "old",
    refreshToken: "r1",
    expiresAt: iso(30_000),
    refreshTokenExpiresAt: iso(100 * HOUR),
  });
  expect(await f.service(f.respond(renewedBody)).tokenFor("person")).toBe(
    "new-access",
  );
});

test("an expired token is renewed and the new refresh token is stored in its place", async () => {
  const f = await fixture({
    accessToken: "old",
    refreshToken: "r1",
    expiresAt: iso(-HOUR),
    refreshTokenExpiresAt: iso(100 * HOUR),
  });
  expect(await f.service(f.respond(renewedBody)).tokenFor("person")).toBe(
    "new-access",
  );
  expect(f.calls.fetched[0]).toMatchObject({
    grant_type: "refresh_token",
    refresh_token: "r1",
    client_id: "client",
  });
  const stored = await f.current();
  expect(stored?.accessToken).toBe("new-access");
  expect(stored?.refreshToken).toBe("new-refresh");
  expect(stored?.expiresAt).toBe(iso(8 * HOUR));
});

test("two requests at once spend the refresh token once", async () => {
  const f = await fixture({
    accessToken: "old",
    refreshToken: "r1",
    expiresAt: iso(-HOUR),
    refreshTokenExpiresAt: iso(100 * HOUR),
  });
  const service = f.service(f.respond(renewedBody));
  const [a, b] = await Promise.all([
    service.tokenFor("person"),
    service.tokenFor("person"),
  ]);
  expect([a, b]).toEqual(["new-access", "new-access"]);
  expect(f.calls.fetched).toHaveLength(1);
});

test("a refresh token GitHub refuses ends the connection and asks the person to reconnect", async () => {
  const f = await fixture({
    accessToken: "old",
    refreshToken: "r1",
    expiresAt: iso(-HOUR),
    refreshTokenExpiresAt: iso(100 * HOUR),
  });
  const error = await f
    .service(f.respond({ error: "bad_refresh_token" }))
    .tokenFor("person")
    .catch((e) => e);
  expect(error).toBeInstanceOf(GithubLinkRequiredError);
  expect(error.reason).toBe("reconnect");
  expect(f.calls.revoked).toEqual(["cred-1"]);
  expect(f.calls.reconnect).toEqual(["link-1"]);
});

test("a refresh token past its own expiry is not sent to GitHub", async () => {
  const f = await fixture({
    accessToken: "old",
    refreshToken: "r1",
    expiresAt: iso(-HOUR),
    refreshTokenExpiresAt: iso(-1000),
  });
  const error = await f
    .service(f.respond(renewedBody))
    .tokenFor("person")
    .catch((e) => e);
  expect(error.reason).toBe("reconnect");
  expect(f.calls.fetched).toHaveLength(0);
});

test("an expired token with no refresh token asks the person to reconnect", async () => {
  const f = await fixture({
    accessToken: "old",
    refreshToken: null,
    expiresAt: iso(-HOUR),
    refreshTokenExpiresAt: null,
  });
  const error = await f
    .service(f.respond(renewedBody))
    .tokenFor("person")
    .catch((e) => e);
  expect(error.reason).toBe("reconnect");
});

test("GitHub being down leaves the connection exactly as it was", async () => {
  const stored = {
    accessToken: "old",
    refreshToken: "r1",
    expiresAt: iso(-HOUR),
    refreshTokenExpiresAt: iso(100 * HOUR),
  };
  const f = await fixture(stored);
  const error = await f
    .service(f.respond({}, 503))
    .tokenFor("person")
    .catch((e) => e);
  expect(error).toBeInstanceOf(GithubOAuthError);
  expect(error).not.toBeInstanceOf(GithubLinkRequiredError);
  expect(f.calls.revoked).toHaveLength(0);
  expect(f.calls.reconnect).toHaveLength(0);
  expect(await f.current()).toEqual(stored);
});

test("a credential that has been revoked asks the person to reconnect", async () => {
  const f = await fixture(null);
  const error = await f
    .service(f.respond({}))
    .tokenFor("person")
    .catch((e) => e);
  expect(error.reason).toBe("reconnect");
});

test("refreshGithubTokens reads GitHub's answer and sends the client secret in the body", async () => {
  let sent: Record<string, unknown> = {};
  const tokens = await refreshGithubTokens(
    { clientId: "c", clientSecret: "s", refreshToken: "r" },
    (async (_url: unknown, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify(renewedBody));
    }) as unknown as typeof fetch,
    NOW,
  );
  expect(sent).toEqual({
    client_id: "c",
    client_secret: "s",
    grant_type: "refresh_token",
    refresh_token: "r",
  });
  expect(tokens).toEqual({
    accessToken: "new-access",
    refreshToken: "new-refresh",
    expiresAt: iso(8 * HOUR),
    refreshTokenExpiresAt: iso(180 * 24 * HOUR),
  });
});

test("only bad_refresh_token ends the grant; other GitHub errors do not", async () => {
  const answer = (body: unknown, status = 200) =>
    (async () =>
      new Response(JSON.stringify(body), {
        status,
      })) as unknown as typeof fetch;
  const input = { clientId: "c", clientSecret: "s", refreshToken: "r" };
  await expect(
    refreshGithubTokens(input, answer({ error: "bad_refresh_token" })),
  ).rejects.toBeInstanceOf(GithubGrantEndedError);
  const other = await refreshGithubTokens(
    input,
    answer({ error: "incorrect_client_credentials" }),
  ).catch((e) => e);
  expect(other).toBeInstanceOf(GithubOAuthError);
  expect(other).not.toBeInstanceOf(GithubGrantEndedError);
  const down = await refreshGithubTokens(input, (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch).catch((e) => e);
  expect(down).not.toBeInstanceOf(GithubGrantEndedError);
});
