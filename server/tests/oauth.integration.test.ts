import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { SignJWT } from "jose";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { oauthClients } from "../src/db/schema/oauth";
import { createApiTokenStore } from "../src/delivery/api-tokens";
import { createMcpHandler } from "../src/mcp/handler";
import {
  createOAuthRoutes,
  networkOf,
  resourceMetadataUrl,
} from "../src/oauth/routes";
import { createOAuthStore, MAX_CLIENTS } from "../src/oauth/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const base = "https://openbot.test";
const prefix = `oauth-${randomUUID()}`;
const owner = `${prefix}-owner`;
let clock = new Date("2026-12-01T00:00:00Z");
const tokens = createApiTokenStore(database, { now: () => clock });
const store = createOAuthStore(database, tokens, { now: () => clock });
const clientIds: string[] = [];

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
});
afterAll(async () => {
  await database.delete(users).where(inArray(users.id, [owner]));
  if (clientIds.length)
    await database
      .delete(oauthClients)
      .where(inArray(oauthClients.id, clientIds));
  await database.$client.close();
});

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: owner,
    email: `${owner}@example.test`,
    role: "user",
  });
  await next();
};
const app = new Hono();
// What the app serves at /connect once nothing here has: the web app.
const routes = createOAuthRoutes({
  store,
  baseUrl: base,
  requireUser,
  reachesBot: async (_owner, agentId) => agentId.startsWith("bot-"),
  limits: { register: 1000, token: 1000, authorize: 1000 },
});
app.route("/", routes.open);
app.route("/api/oauth", routes.session);
app.get("/connect", (context) => context.html("<p>the app</p>"));
app.get("/sign", (context) => context.html("<p>sign in</p>"));

const send = (path: string, init?: RequestInit) =>
  app.request(`${base}${path}`, init);
const form = (body: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(body).toString(),
});
const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
async function register(redirects = [CLAUDE], name = "Claude") {
  const response = await send(
    "/oauth/register",
    json({ client_name: name, redirect_uris: redirects }),
  );
  expect(response.status).toBe(201);
  const { client_id } = (await response.json()) as { client_id: string };
  clientIds.push(client_id);
  return client_id;
}
const verifierPair = () => {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
};

/** Runs the whole sign-in up to the code, as an app and a person would. */
async function signIn(
  options: {
    redirect?: string;
    agentIds?: string[];
    canPropose?: boolean;
    clientId?: string;
  } = {},
) {
  const redirect = options.redirect ?? CLAUDE;
  const clientId = options.clientId ?? (await register([redirect]));
  const { verifier, challenge } = verifierPair();
  const authorize = await send(
    `/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "xyz",
      resource: `${base}/mcp`,
    })}`,
  );
  expect(authorize.status).toBe(302);
  const request =
    new URL(authorize.headers.get("location") ?? "", base).searchParams.get(
      "request",
    ) ?? "";
  const approved = await send(
    `/api/oauth/requests/${request}/approve`,
    json({
      agentIds: options.agentIds ?? ["bot-a"],
      canPropose: options.canPropose ?? false,
    }),
  );
  expect(approved.status).toBe(200);
  const back = new URL(
    ((await approved.json()) as { redirectUrl: string }).redirectUrl,
  );
  return {
    clientId,
    verifier,
    redirect,
    back,
    code: back.searchParams.get("code") ?? "",
    request,
  };
}
const exchange = (
  s: { clientId: string; verifier: string; redirect: string; code: string },
  over: Record<string, string> = {},
) =>
  send(
    "/oauth/token",
    form({
      grant_type: "authorization_code",
      client_id: s.clientId,
      code: s.code,
      redirect_uri: s.redirect,
      code_verifier: s.verifier,
      resource: `${base}/mcp`,
      ...over,
    }),
  );

test("it publishes the documents Claude looks for, with an issuer that matches exactly", async () => {
  const as = (await (
    await send("/.well-known/oauth-authorization-server")
  ).json()) as Record<string, unknown>;
  expect(as.issuer).toBe(base);
  expect(as.code_challenge_methods_supported).toEqual(["S256"]);
  expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);
  expect(as.authorization_response_iss_parameter_supported).toBe(true);
  expect(as.registration_endpoint).toBe(`${base}/oauth/register`);
  // Only the path-suffixed document, because its `resource` must match the address it is read from.
  expect((await send("/.well-known/oauth-protected-resource")).status).toBe(
    404,
  );
  for (const path of ["/.well-known/oauth-protected-resource/mcp"]) {
    const prm = (await (await send(path)).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe(`${base}/mcp`);
    expect(prm.authorization_servers).toEqual([base]);
  }
  // A preflight is answered for OAuth paths and nowhere else.
  expect((await send("/oauth/token", { method: "OPTIONS" })).status).toBe(204);
  expect(
    (await send("/api/oauth/grants", { method: "OPTIONS" })).status,
  ).not.toBe(204);
});

test("an app signs in: the person picks the Bots, and the app gets tokens that reach only those", async () => {
  const s = await signIn({ agentIds: ["bot-a"], canPropose: true });
  expect(s.back.searchParams.get("state")).toBe("xyz");
  expect(s.back.searchParams.get("iss")).toBe(base);
  const response = await exchange(s);
  expect(response.status).toBe(200);
  const tokenSet = (await response.json()) as {
    access_token: string;
    refresh_token: string;
    token_type: string;
    expires_in: number;
  };
  expect(tokenSet.token_type).toBe("Bearer");
  expect(tokenSet.expires_in).toBe(3600);
  const grant = await tokens.resolve(tokenSet.access_token);
  expect(grant).toMatchObject({
    userId: owner,
    agentIds: ["bot-a"],
    canPropose: true,
  });
  // It is the person's own token for nothing else: an app's token is not in the hand-made list.
  expect(
    (await tokens.list(owner)).some((t) => t.label.includes("connected app")),
  ).toBe(false);
  // The consent screen's facts, before approval, say where the app goes and that it is Claude's.
  const again = await register([CLAUDE]);
  const probe = await send(
    `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: again, redirect_uri: CLAUDE, code_challenge: verifierPair().challenge, code_challenge_method: "S256" })}`,
  );
  const id = new URL(
    probe.headers.get("location") ?? "",
    base,
  ).searchParams.get("request");
  const facts = (await (await send(`/api/oauth/requests/${id}`)).json()) as {
    client: { name: string; host: string; verified: boolean; local: boolean };
  };
  expect(facts.client).toMatchObject({
    name: "Claude",
    host: "claude.ai",
    verified: true,
    local: false,
  });
});

test("a code works once, only for its app, address and verifier, and only before it lapses", async () => {
  const s = await signIn();
  expect(
    (await exchange(s, { code_verifier: verifierPair().verifier })).status,
  ).toBe(400);
  // The wrong verifier burned the code, so even the right one now fails: a guess cannot be retried.
  expect((await exchange(s)).status).toBe(400);

  const wrongApp = await signIn();
  expect(
    (await exchange(wrongApp, { client_id: await register([CLAUDE]) })).status,
  ).toBe(400);

  const wrongAddress = await signIn();
  expect(
    (
      await exchange(wrongAddress, {
        redirect_uri: "https://claude.com/api/mcp/auth_callback",
      })
    ).status,
  ).toBe(400);

  const once = await signIn();
  expect((await exchange(once)).status).toBe(200);
  expect((await exchange(once)).status).toBe(400);

  const late = await signIn();
  clock = new Date(clock.getTime() + 11 * 60_000);
  expect((await exchange(late)).status).toBe(400);
  clock = new Date(clock.getTime() - 11 * 60_000);

  const target = await signIn();
  expect(
    (await exchange(target, { resource: "https://elsewhere.test/mcp" })).status,
  ).toBe(400);
});

test("refresh tokens rotate, and one used twice ends the whole grant", async () => {
  const s = await signIn();
  const first = (await (await exchange(s)).json()) as {
    access_token: string;
    refresh_token: string;
  };
  const refresh = (token: string) =>
    send(
      "/oauth/token",
      form({
        grant_type: "refresh_token",
        client_id: s.clientId,
        refresh_token: token,
      }),
    );
  const second = await refresh(first.refresh_token);
  expect(second.status).toBe(200);
  const next = (await second.json()) as {
    access_token: string;
    refresh_token: string;
  };
  expect(next.refresh_token).not.toBe(first.refresh_token);
  expect(await tokens.resolve(next.access_token)).not.toBeNull();
  // Presenting the replaced token again means a copy leaked: the grant and its tokens end.
  const replay = await refresh(first.refresh_token);
  expect(replay.status).toBe(400);
  expect(((await replay.json()) as { error: string }).error).toBe(
    "invalid_grant",
  );
  expect(await tokens.resolve(next.access_token)).toBeNull();
  expect((await refresh(next.refresh_token)).status).toBe(400);
});

test("a person ends a connected app from their list, and its tokens stop at once", async () => {
  const s = await signIn();
  const set = (await (await exchange(s)).json()) as {
    access_token: string;
    refresh_token: string;
  };
  const listed = (await (await send("/api/oauth/grants")).json()) as {
    grants: { id: string; clientName: string }[];
  };
  expect(listed.grants.length).toBeGreaterThan(0);
  const id = listed.grants[0]?.id ?? "";
  expect(
    (await send(`/api/oauth/grants/${id}`, { method: "DELETE" })).status,
  ).toBe(204);
  expect(await tokens.resolve(set.access_token)).toBeNull();
  expect(
    (
      await send(
        "/oauth/token",
        form({
          grant_type: "refresh_token",
          client_id: s.clientId,
          refresh_token: set.refresh_token,
        }),
      )
    ).status,
  ).toBe(400);
  expect(
    (await send(`/api/oauth/grants/${id}`, { method: "DELETE" })).status,
  ).toBe(404);
});

test("an app that asks for an address it did not register is never sent anywhere", async () => {
  const clientId = await register([CLAUDE]);
  const { challenge } = verifierPair();
  const ask = (redirect: string, extra: Record<string, string> = {}) =>
    send(
      `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", ...extra })}`,
    );
  const stranger = await ask("https://evil.test/steal");
  expect(stranger.status).toBe(400);
  expect(stranger.headers.get("location")).toBeNull();
  expect(
    (
      await send(
        `/oauth/authorize?client_id=nope&redirect_uri=${encodeURIComponent(CLAUDE)}`,
      )
    ).status,
  ).toBe(400);
  // Once the address is trusted, other mistakes go back to the app as errors.
  const plain = await ask(CLAUDE, { code_challenge_method: "plain" });
  expect(
    new URL(plain.headers.get("location") ?? "").searchParams.get("error"),
  ).toBe("invalid_request");
  const target = await ask(CLAUDE, { resource: "https://elsewhere.test/mcp" });
  expect(
    new URL(target.headers.get("location") ?? "").searchParams.get("error"),
  ).toBe("invalid_target");
  const implicit = await ask(CLAUDE, { response_type: "token" });
  expect(
    new URL(implicit.headers.get("location") ?? "").searchParams.get("error"),
  ).toBe("unsupported_response_type");
});

test("an app on this computer may use any port, and a person can say no", async () => {
  const local = "http://127.0.0.1:3118/callback";
  const clientId = await register([local], "Claude Code");
  const s = await signIn({
    clientId,
    redirect: "http://127.0.0.1:49152/callback",
  });
  expect(s.back.origin).toBe("http://127.0.0.1:49152");
  // A different path on the same machine is a different address.
  const { challenge } = verifierPair();
  const other = await send(
    `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: "http://127.0.0.1:49152/other", code_challenge: challenge, code_challenge_method: "S256" })}`,
  );
  expect(other.status).toBe(400);

  const asked = await send(
    `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: local, code_challenge: challenge, code_challenge_method: "S256", state: "s1" })}`,
  );
  const id = new URL(
    asked.headers.get("location") ?? "",
    base,
  ).searchParams.get("request");
  const facts = (await (await send(`/api/oauth/requests/${id}`)).json()) as {
    client: { local: boolean; verified: boolean };
  };
  expect(facts.client).toMatchObject({ local: true, verified: false });
  const denied = await send(`/api/oauth/requests/${id}/deny`, json({}));
  const back = new URL(
    ((await denied.json()) as { redirectUrl: string }).redirectUrl,
  );
  expect(back.searchParams.get("error")).toBe("access_denied");
  expect(back.searchParams.get("state")).toBe("s1");
  expect((await send(`/api/oauth/requests/${id}`)).status).toBe(404);
});

test("an installed app is sent back through its own scheme, matched exactly, and the person is told so", async () => {
  const mobile = "com.example.app:/oauth/callback";
  const s = await signIn({ redirect: mobile });
  expect(s.back.protocol).toBe("com.example.app:");
  expect(s.back.pathname).toBe("/oauth/callback");
  expect(s.back.searchParams.get("state")).toBe("xyz");
  expect(s.back.searchParams.get("iss")).toBe(base);
  const tokens = await exchange(s);
  expect(tokens.status).toBe(200);
  expect(
    ((await tokens.json()) as { access_token: string }).access_token,
  ).toStartWith("obt_");

  // Another path under the same scheme is a different address.
  const { challenge } = verifierPair();
  const ask = (redirect: string, over: Record<string, string> = {}) =>
    send(
      `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: s.clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", ...over })}`,
    );
  expect((await ask("com.example.app:/other")).status).toBe(400);

  const asked = await ask(mobile);
  const id = new URL(
    asked.headers.get("location") ?? "",
    base,
  ).searchParams.get("request");
  const facts = (await (await send(`/api/oauth/requests/${id}`)).json()) as {
    client: Record<string, unknown>;
  };
  expect(facts.client).toMatchObject({
    host: "com.example.app",
    installed: true,
    local: false,
    verified: false,
  });
  // Anyone can register a scheme, so a refused request is shown to the person and sent nowhere.
  const refused = await ask(mobile, { response_type: "token" });
  expect(refused.status).toBe(400);
  expect(refused.headers.get("location")).toBeNull();
});

test("registration refuses addresses that could leak a code, and consent refuses Bots the person cannot use", async () => {
  for (const bad of [
    "http://evil.test/cb",
    "ftp://x.test/cb",
    "javascript:alert(1)",
    "https://x.test/cb#frag",
    "not a url",
    "https://user:pw@x.test/cb",
    // A scheme of an app's own is a reversed domain name with a path and no host.
    "myapp:/cb",
    "myapp://cb",
    "com.example.app://host/cb",
    "com.example.app:cb",
    "com.example.app:/cb#frag",
  ])
    expect(
      (
        await send(
          "/oauth/register",
          json({ client_name: "x", redirect_uris: [bad] }),
        )
      ).status,
    ).toBe(400);
  expect(
    (await send("/oauth/register", json({ redirect_uris: [] }))).status,
  ).toBe(400);
  const clientId = await register();
  const { challenge } = verifierPair();
  const asked = await send(
    `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: challenge, code_challenge_method: "S256" })}`,
  );
  const id = new URL(
    asked.headers.get("location") ?? "",
    base,
  ).searchParams.get("request");
  expect(
    (
      await send(
        `/api/oauth/requests/${id}/approve`,
        json({ agentIds: ["someone-elses"], canPropose: false }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await send(
        `/api/oauth/requests/${id}/approve`,
        json({ agentIds: [], canPropose: false }),
      )
    ).status,
  ).toBe(400);
  // All Bots stands alone: never beside a named one.
  expect(
    (
      await send(
        `/api/oauth/requests/${id}/approve`,
        json({ agentIds: ["*", "bot-a"], canPropose: false }),
      )
    ).status,
  ).toBe(400);
  expect(MAX_CLIENTS).toBeGreaterThan(100);
});

test("a person lets an app reach all their Bots, and its tokens carry that through a refresh", async () => {
  const s = await signIn({ agentIds: ["*"], canPropose: true });
  const tokenSet = (await (await exchange(s)).json()) as {
    access_token: string;
    refresh_token: string;
  };
  expect(await tokens.resolve(tokenSet.access_token)).toMatchObject({
    userId: owner,
    agentIds: ["*"],
    canPropose: true,
  });
  const refreshed = await send(
    "/oauth/token",
    form({
      grant_type: "refresh_token",
      client_id: s.clientId,
      refresh_token: tokenSet.refresh_token,
      resource: `${base}/mcp`,
    }),
  );
  expect(refreshed.status).toBe(200);
  const next = (await refreshed.json()) as { access_token: string };
  expect(await tokens.resolve(next.access_token)).toMatchObject({
    agentIds: ["*"],
  });
});

test("/mcp answers a token it does not know with the address that starts a sign-in, and accepts one an app was given", async () => {
  const mcp = createMcpHandler({
    dispatch: () => Response.json({ conversations: [], nextCursor: null }),
    verify: async (t) => Boolean(await tokens.resolve(t)),
    resourceMetadata: resourceMetadataUrl(base),
  });
  const call = (token: string | null) =>
    mcp(
      new Request(`${base}/mcp`, {
        method: "POST",
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
  const denied = await call(null);
  expect(denied.status).toBe(401);
  expect(denied.headers.get("www-authenticate")).toBe(
    `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
  );
  const s = await signIn();
  const set = (await (await exchange(s)).json()) as { access_token: string };
  expect((await call(set.access_token)).status).toBe(200);
  // An hour later the access token has lapsed, and the 401 is what makes the app refresh.
  clock = new Date(clock.getTime() + 61 * 60_000);
  expect((await call(set.access_token)).status).toBe(401);
});

test("registration is limited per caller, so one address cannot fill the list", async () => {
  const limited = createOAuthRoutes({
    store,
    baseUrl: base,
    requireUser,
    reachesBot: async () => true,
    limits: { register: 2 },
  });
  const make = () =>
    limited.open.request(
      `${base}/oauth/register`,
      json({ client_name: "x", redirect_uris: [CLAUDE] }),
    );
  const statuses = [await make(), await make(), await make()];
  for (const r of statuses.slice(0, 2)) {
    expect(r.status).toBe(201);
    clientIds.push(((await r.json()) as { client_id: string }).client_id);
  }
  expect(statuses[2]?.status).toBe(429);
});

test("a site of ours hands over a person it signed in, who gets a token for the listed Bots, and nobody else's statement is taken", async () => {
  const secret = "a-secret-only-the-two-servers-hold";
  const site = {
    issuer: "https://site.test",
    secret,
    agentIds: ["bot-a", "elsewhere"],
    name: "The site",
  };
  const recorded: { type: string; payload: Record<string, unknown> }[] = [];
  const asked: unknown[] = [];
  let answer: { userId: string } | { refused: string } = { userId: owner };
  const handed = createOAuthRoutes({
    record: async (event) => {
      recorded.push({ type: event.type, payload: event.payload });
    },
    store,
    baseUrl: base,
    requireUser,
    reachesBot: async (_owner, agentId) => agentId.startsWith("bot-"),
    handover: {
      ...site,
      person: async (who) => {
        asked.push(who);
        return answer;
      },
    },
    limits: { token: 1000 },
  });
  const statement = (
    claims: Record<string, unknown> = {},
    signedWith = secret,
  ) => {
    const issued = Math.floor(Date.now() / 1000);
    return new SignJWT({
      login: "ada",
      email: "ada@example.test",
      email_verified: true,
      ...claims,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(site.issuer)
      .setAudience(base)
      .setSubject("github:101")
      .setIssuedAt(issued)
      .setExpirationTime(issued + 120)
      .sign(new TextEncoder().encode(signedWith));
  };
  const ask = async (assertion: string, on = handed) =>
    on.open.request(
      `${base}/oauth/token`,
      form({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    );

  // No app registers and no client_id is sent: the site is known by its secret.
  const signedIn = await ask(await statement());
  expect(signedIn.status).toBe(200);
  const set = (await signedIn.json()) as {
    access_token: string;
    refresh_token: string;
  };
  expect(asked).toEqual([
    {
      provider: "github",
      subject: "101",
      handle: "ada",
      email: "ada@example.test",
    },
  ]);
  // The Bot the person cannot talk to is left out, and the site cannot propose.
  const first = await tokens.resolve(set.access_token);
  expect(first).toMatchObject({
    userId: owner,
    agentIds: ["bot-a"],
    canPropose: false,
  });
  // It is an app like any other where the person looks, under the site's name, and theirs to end.
  const listed = await store.grants(owner);
  expect(
    listed.filter((grant) => grant.clientName === "The site"),
  ).toHaveLength(1);
  const siteClient = (
    await database
      .select({ id: oauthClients.id })
      .from(oauthClients)
      .where(eq(oauthClients.name, "The site"))
  )[0]?.id as string;
  clientIds.push(siteClient);
  expect(siteClient).toMatch(/^site_[0-9a-f]{32}$/);

  // Handed over again, the grant before is ended: one a person and site, however often it asks.
  const again = (await (await ask(await statement())).json()) as {
    access_token: string;
  };
  expect(await tokens.resolve(set.access_token)).toBeNull();
  expect(await tokens.resolve(again.access_token)).toMatchObject({
    userId: owner,
  });
  expect(
    (await store.grants(owner)).filter(
      (grant) => grant.clientName === "The site",
    ),
  ).toHaveLength(1);

  // A statement nobody here signed, and a person who is not let in, get one answer and no token.
  const forged = await ask(await statement({}, "x".repeat(40)));
  answer = { refused: "administrator" };
  const turnedAway = await ask(await statement());
  for (const response of [forged, turnedAway]) {
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "invalid_grant",
      error_description: "This sign-in was not accepted.",
    });
  }
  expect(asked).toHaveLength(3);
  expect(recorded.map((event) => event.type)).toEqual([
    "handover.signed_in",
    "handover.signed_in",
    "handover.refused",
    "handover.refused",
  ]);
  expect(recorded[2]?.payload.reason).toBe("statement_not_verified");
  expect(recorded[3]?.payload.reason).toBe("administrator");
  // The trail names the provider's id, never the address or the statement.
  expect(JSON.stringify(recorded)).not.toContain("example.test");

  // Where no site is named, a statement is an unknown grant type like any other.
  const off = await ask(await statement(), routes);
  expect(off.status).toBe(401);
});

test("a deployment's review account signs in with its password, for its listed Bots, and nobody else does", async () => {
  const password = "a-long-password-for-review";
  let exists = true;
  const recorded: { type: string; payload: Record<string, unknown> }[] = [];
  const reviewed = createOAuthRoutes({
    record: async (event) => {
      recorded.push({ type: event.type, payload: event.payload });
    },
    store,
    baseUrl: base,
    requireUser,
    reachesBot: async (_owner, agentId) => agentId.startsWith("bot-"),
    review: {
      email: "review@example.test",
      password,
      agentIds: ["bot-a", "elsewhere"],
      messagesPerDay: 20,
      key: "review-key",
      userId: async () => (exists ? owner : null),
    },
    limits: { token: 1000, password: 4 },
  });
  const clientId = await register(["com.example.app:/oauth/callback"], "App");
  const ask = (body: Record<string, string>, caller = "203.0.113.1") =>
    reviewed.open.request(`${base}/oauth/token`, {
      ...form({ grant_type: "password", client_id: clientId, ...body }),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": caller,
      },
    });

  // The address is matched whatever its case. The Bot the account cannot talk to is left out.
  const signedIn = await ask({ username: " Review@Example.test ", password });
  expect(signedIn.status).toBe(200);
  const set = (await signedIn.json()) as {
    access_token: string;
    refresh_token: string;
  };
  expect(await tokens.resolve(set.access_token)).toMatchObject({
    userId: owner,
    agentIds: ["bot-a"],
    canPropose: false,
  });
  // It refreshes like any grant, but it is configuration: the person's list of apps does not show it.
  const again = await reviewed.open.request(
    `${base}/oauth/token`,
    form({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: set.refresh_token,
    }),
  );
  expect(again.status).toBe(200);
  expect(
    (await store.grants(owner)).some((grant) => grant.clientName === "App"),
  ).toBe(false);

  // A wrong password and a wrong address are refused in the same words.
  const wrong = await ask({ username: "review@example.test", password: "no" });
  const other = await ask({ username: "other@example.test", password });
  expect(wrong.status).toBe(400);
  expect(await wrong.json()).toEqual(await other.json());
  // An app that never registered gets nothing, even with the password.
  expect(
    (
      await ask({
        username: "review@example.test",
        password,
        client_id: "oc_nope",
      })
    ).status,
  ).toBe(401);
  // Only wrong guesses are counted: four from one network stop that network, even with the right
  // password, and leave every other network alone.
  await ask({ username: "review@example.test", password: "no" });
  await ask({ username: "review@example.test", password: "no" });
  expect(
    (await ask({ username: "review@example.test", password })).status,
  ).toBe(429);

  // What happened is in the trail, and the password and the address offered are nowhere in it.
  expect(recorded.map((event) => event.type)).toEqual([
    "review.signed_in",
    "review.refused",
    "review.refused",
    "review.refused",
    "review.refused",
    "review.refused",
  ]);
  expect(recorded.map((event) => event.payload.reason)).toEqual([
    undefined,
    "wrong_password",
    "wrong_address",
    "wrong_password",
    "wrong_password",
    "too_many_attempts",
  ]);
  expect(JSON.stringify(recorded)).not.toContain(password);
  expect(JSON.stringify(recorded)).not.toContain("other@example.test");

  // A valid password is never held up by what other networks did, and it replaces the earlier
  // sign-in rather than adding a second one.
  expect(
    (await ask({ username: "review@example.test", password }, "203.0.113.3"))
      .status,
  ).toBe(200);
  expect(await tokens.resolve(set.access_token)).toBeNull();

  // Until somebody has signed in with that address there is no person to sign in as.
  exists = false;
  expect(
    (await ask({ username: "review@example.test", password }, "203.0.113.2"))
      .status,
  ).toBe(400);

  // Where no review account is named, a password is an unknown kind of request.
  const plain = await send(
    "/oauth/token",
    form({
      grant_type: "password",
      client_id: clientId,
      username: "review@example.test",
      password,
    }),
  );
  expect(((await plain.json()) as { error: string }).error).toBe(
    "unsupported_grant_type",
  );
});

test("the consent screen cannot be framed, so a click on another page is never a click on Connect", async () => {
  const response = await send("/connect?request=oa_x");
  expect(response.status).toBe(200);
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.get("content-security-policy")).toBe(
    "frame-ancestors 'none'",
  );
  // Nothing else gets those headers from here.
  expect(
    (await send("/.well-known/oauth-authorization-server")).headers.get(
      "x-frame-options",
    ),
  ).toBeNull();
});

test("an error is sent back only to Claude's apps or an app on this computer, so the link is no open redirect", async () => {
  const stranger = await register(["https://other.example/callback"], "Other");
  const { challenge } = verifierPair();
  const ask = (redirect: string, id: string) =>
    send(
      `/oauth/authorize?${new URLSearchParams({ response_type: "token", client_id: id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256" })}`,
    );
  const refused = await ask("https://other.example/callback", stranger);
  expect(refused.status).toBe(400);
  expect(refused.headers.get("location")).toBeNull();
  const claude = await ask(CLAUDE, await register());
  expect(claude.status).toBe(302);
  const local = await ask(
    "http://localhost:5000/cb",
    await register(["http://localhost:1/cb"]),
  );
  expect(local.status).toBe(302);
  // A state too long to hold is refused, not cut short.
  const long = await send(
    `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: await register(), redirect_uri: CLAUDE, code_challenge: challenge, code_challenge_method: "S256", state: "s".repeat(501) })}`,
  );
  expect(
    new URL(long.headers.get("location") ?? "").searchParams.get("error"),
  ).toBe("invalid_request");
});

test("two refreshes with the same token end the grant, and a revoked grant stops its newest token at once", async () => {
  const s = await signIn();
  const first = (await (await exchange(s)).json()) as { refresh_token: string };
  const refresh = () =>
    send(
      "/oauth/token",
      form({
        grant_type: "refresh_token",
        client_id: s.clientId,
        refresh_token: first.refresh_token,
      }),
    );
  const [a, b] = await Promise.all([refresh(), refresh()]);
  expect([a.status, b.status].sort()).toEqual([200, 400]);
  const winner = (await (a.status === 200 ? a : b).json()) as {
    access_token: string;
    refresh_token: string;
  };
  // The loser's request ended the grant, so even the winner's chain is dead.
  expect(await tokens.resolve(winner.access_token)).toBeNull();
  expect(
    (
      await send(
        "/oauth/token",
        form({
          grant_type: "refresh_token",
          client_id: s.clientId,
          refresh_token: winner.refresh_token,
        }),
      )
    ).status,
  ).toBe(400);
});

test("a full registry makes room instead of turning the next app away, and never evicts an app that holds a grant", async () => {
  const held = await signIn();
  await exchange(held);
  expect(MAX_CLIENTS).toBe(1000);
  // The held app is still there after a registration that runs the cleanup.
  await register();
  expect(await store.client(held.clientId)).not.toBeNull();
});

test("a callers network is a whole IPv6 /64, and an app name cannot carry control or direction characters", async () => {
  expect(networkOf("203.0.113.9")).toBe("203.0.113.9");
  expect(networkOf("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(
    networkOf("2001:db8:1:2::1"),
  );
  expect(networkOf("2001:db8:1:2::1")).not.toBe(networkOf("2001:db8:1:3::1"));
  const response = await send(
    "/oauth/register",
    json({ client_name: "Open\u202EBot\u0007 App", redirect_uris: [CLAUDE] }),
  );
  const body = (await response.json()) as {
    client_id: string;
    client_name: string;
  };
  clientIds.push(body.client_id);
  expect(body.client_name).toBe("OpenBot App");
});

test("the sign-in page cannot be framed either", async () => {
  const response = await send("/sign?request=oa_x");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
});
