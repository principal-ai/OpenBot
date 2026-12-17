/**
 * Principal AI as an OAuth authorization server for its own `/mcp`, so Claude can connect by address.
 *
 * Two surfaces. The public one is what an app talks to and needs no session: discovery documents,
 * registration, `/oauth/authorize` (which only sends the person to the consent screen), the token
 * endpoint and revocation. The session one is what the person's browser talks to, to read the consent
 * screen, answer it, and list or end what they granted.
 *
 * Nothing here is wider than an API token. The person chooses the Bots, and "can propose" is off
 * unless they turn it on. The consent screen says where the app will go next and whether that is one
 * of Claude's own apps, because anyone can register an app and a name proves nothing.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import { ALL_BOTS, allBotsRefusal } from "../delivery/api-tokens";
import {
  HANDOVER_GRANT,
  type HandoverPerson,
  HandoverRefused,
  type HandoverSite,
  verifyHandover,
} from "./handover";
import {
  acceptableRedirect,
  canonicalResource,
  describeRedirect,
} from "./redirects";
import type { ReviewAccount } from "./review";
import { OAuthError, type OAuthStore } from "./store";

export type OAuthRouteDeps = {
  store: OAuthStore;
  /** This deployment's public address, with no trailing slash. It is the issuer, exactly. */
  baseUrl: string;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /** Whether the person may use this Bot, asked before they can pick it for an app. */
  reachesBot(owner: string, agentId: string): Promise<boolean>;
  /**
   * The one account that may sign in with a password, for an app store's reviewer (see review.ts).
   * Absent: no password is accepted from anyone.
   */
  review?: ReviewAccount & {
    /** The person that account is, or null while nobody has signed in with its address. */
    userId(): Promise<string | null>;
  };
  /**
   * The one other site that signs people in itself and hands them over (see handover.ts). Absent: no
   * statement is accepted from anyone.
   */
  handover?: HandoverSite & {
    /**
     * The person a verified statement is about, made if they are new here and may be let in. A
     * refusal says why, for the trail; the site is told only that it was refused.
     */
    person(
      who: HandoverPerson,
    ): Promise<{ userId: string } | { refused: string }>;
  };
  /**
   * Records what happened to the review account's password sign-in and to a site's handovers, since
   * nothing in the app shows either. Never throws: a trail that is down does not turn a sign-in into
   * an error.
   */
  record?(event: {
    type:
      | "review.signed_in"
      | "review.refused"
      | "handover.signed_in"
      | "handover.refused";
    userId?: string;
    payload: Record<string, unknown>;
  }): Promise<void>;
  /** Requests one caller may make, for the tests to raise. */
  limits?: {
    register?: number;
    token?: number;
    authorize?: number;
    password?: number;
  };
};

/** Compared as digests, so neither the length nor the place two values differ shows in the time taken. */
function sameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

/**
 * A counter per caller and window, in memory. One instance serves everyone, so this is enough.
 * Entries are dropped as they expire and never all at once, so a flood of callers cannot reset the
 * counters of everyone else.
 */
function limiter(limit: number, windowMs: number) {
  const seen = new Map<string, { count: number; resetsAt: number }>();
  return (key: string, at = Date.now()): boolean => {
    if (seen.size > 5000) {
      for (const [other, entry] of seen)
        if (entry.resetsAt <= at) seen.delete(other);
      // Still full of live entries: the oldest go first. Map keeps insertion order.
      for (const other of seen.keys()) {
        if (seen.size <= 4000) break;
        seen.delete(other);
      }
    }
    const entry = seen.get(key);
    if (!entry || entry.resetsAt <= at) {
      seen.set(key, { count: 1, resetsAt: at + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

/**
 * Failures per caller and window. Only a refusal is counted, so a right password is never held up by
 * how many others tried, and nobody can use up a shared allowance to lock the reviewer out: a
 * network that guesses wrong is stopped, and no one else is affected.
 */
function failureLimiter(limit: number, windowMs: number) {
  const seen = new Map<string, { count: number; resetsAt: number }>();
  return {
    blocked(key: string, at = Date.now()): boolean {
      const entry = seen.get(key);
      return Boolean(entry && entry.resetsAt > at && entry.count >= limit);
    },
    fail(key: string, at = Date.now()) {
      if (seen.size > 5000) {
        for (const [other, entry] of seen)
          if (entry.resetsAt <= at) seen.delete(other);
        for (const other of seen.keys()) {
          if (seen.size <= 4000) break;
          seen.delete(other);
        }
      }
      const entry = seen.get(key);
      if (!entry || entry.resetsAt <= at)
        seen.set(key, { count: 1, resetsAt: at + windowMs });
      else entry.count += 1;
    },
  };
}

/** The network a caller is on: a whole IPv6 /64, since one person holds billions of those addresses. */
export function networkOf(address: string): string {
  if (!address.includes(":")) return address;
  const groups = address.split("::")[0]?.split(":") ?? [];
  return `v6:${groups.slice(0, 4).join(":")}`;
}

const callerOf = (context: Context) =>
  networkOf(
    context.req.header("cf-connecting-ip") ??
      context.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
      "unknown",
  );

export function metadataFor(baseUrl: string) {
  return {
    authorizationServer: {
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      registration_endpoint: `${baseUrl}/oauth/register`,
      revocation_endpoint: `${baseUrl}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    },
    protectedResource: {
      resource: `${baseUrl}/mcp`,
      authorization_servers: [baseUrl],
      bearer_methods_supported: ["header"],
      resource_name: "Principal AI",
    },
  };
}

/** The address of the resource document, for the 401 that starts a sign-in. */
export const resourceMetadataUrl = (baseUrl: string) =>
  `${baseUrl}/.well-known/oauth-protected-resource/mcp`;

/** A name with no control or direction-changing characters, which can make a title read as something else. */
const plainName = z
  .string()
  .transform((value) =>
    value.replace(/[\p{Cc}\p{Cf}\u202A-\u202E\u2066-\u2069]/gu, "").trim(),
  )
  .pipe(z.string().min(1).max(100));

const registration = z.object({
  client_name: plainName.optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(5),
});

function redirectWith(
  target: string,
  params: Record<string, string | null | undefined>,
  issuer: string,
): string {
  const url = new URL(target);
  for (const [key, value] of Object.entries(params))
    if (value) url.searchParams.set(key, value);
  // The issuer, so an app can tell a response from this server from one a different server sent.
  url.searchParams.set("iss", issuer);
  return url.toString();
}

export function createOAuthRoutes(deps: OAuthRouteDeps) {
  const base = deps.baseUrl.replace(/\/+$/, "");
  const meta = metadataFor(base);
  const resource = canonicalResource(`${base}/mcp`);
  const registerLimit = limiter(deps.limits?.register ?? 20, 60 * 60_000);
  const tokenLimit = limiter(deps.limits?.token ?? 120, 60_000);
  const authorizeLimit = limiter(deps.limits?.authorize ?? 60, 60_000);
  // Wrong passwords are what this counts, so it is far tighter than the token endpoint's own limit.
  // The password is long and the allowance is per network, so a search from one place goes nowhere
  // and a search from many is nowhere near the size of the password.
  const passwordFailures = failureLimiter(
    deps.limits?.password ?? 10,
    10 * 60_000,
  );

  const oauthError = (error: OAuthError) =>
    new Response(
      JSON.stringify({ error: error.code, error_description: error.message }),
      {
        status: error.status,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          ...CORS,
        },
      },
    );
  const json = (body: unknown, status = 200, extra: HeadersInit = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        ...CORS,
        ...extra,
      },
    });

  /* ------------------------------ public: what an app talks to ------------------------------ */
  const open = new Hono();
  // Only these paths, because this is mounted at the root and must not answer anyone else's preflight.
  for (const path of ["/.well-known/*", "/oauth/*"])
    open.options(
      path,
      () => new Response(null, { status: 204, headers: CORS }),
    );
  const discovery = () =>
    json(meta.authorizationServer, 200, {
      "cache-control": "public, max-age=300",
    });
  open.get("/.well-known/oauth-authorization-server", discovery);
  const resourceDoc = () =>
    json(meta.protectedResource, 200, {
      "cache-control": "public, max-age=300",
    });
  open.get("/.well-known/oauth-protected-resource/mcp", resourceDoc);

  open.post(
    "/oauth/register",
    bodyLimit({ maxSize: 16 * 1024 }),
    async (context) => {
      if (!registerLimit(callerOf(context)))
        return oauthError(
          new OAuthError(
            "temporarily_unavailable",
            "Too many registrations. Try again later.",
            429,
          ),
        );
      const parsed = registration.safeParse(
        await context.req.json().catch(() => null),
      );
      if (
        !parsed.success ||
        !parsed.data.redirect_uris.every(acceptableRedirect)
      )
        return new Response(
          JSON.stringify({
            error: "invalid_redirect_uri",
            error_description:
              "Use https addresses, http on this computer, or an installed app's own scheme such as com.example.app:/callback, with no fragment.",
          }),
          {
            status: 400,
            headers: { "content-type": "application/json", ...CORS },
          },
        );
      try {
        const client = await deps.store.registerClient({
          name: parsed.data.client_name ?? "An app",
          redirectUris: parsed.data.redirect_uris,
        });
        return json(
          {
            client_id: client.id,
            client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
            client_name: parsed.data.client_name ?? "An app",
            redirect_uris: parsed.data.redirect_uris,
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          },
          201,
        );
      } catch (error) {
        if (error instanceof OAuthError) return oauthError(error);
        throw error;
      }
    },
  );

  /**
   * Where an app sends the person's browser. Nothing is decided here: it checks the request, keeps it,
   * and hands the person to the consent screen, which is the signed-in part.
   */
  /**
   * The consent screen may not be framed. Anyone can register an app and start a sign-in of their own,
   * which gives them a consent URL to put in a hidden frame under a button of theirs. Refusing to be
   * framed is what stops a click on their page from being a click on Connect.
   */
  const unframed: MiddlewareHandler = async (context, next) => {
    await next();
    context.res.headers.set("x-frame-options", "DENY");
    context.res.headers.set(
      "content-security-policy",
      "frame-ancestors 'none'",
    );
  };
  // The sign-in page too: it hands a signed-in person on to the consent screen without a reload.
  for (const path of ["/connect", "/connect/*", "/sign", "/sign/*"])
    open.use(path, unframed);

  open.get("/oauth/authorize", async (context) => {
    if (!authorizeLimit(callerOf(context)))
      return context.text("Too many requests. Try again in a minute.", 429);
    const query = context.req.query();
    const client = query.client_id
      ? await deps.store.client(query.client_id)
      : null;
    const redirectUri = query.redirect_uri;
    // Until the app and its address are known, nothing is sent anywhere: the person is told instead.
    if (
      !client ||
      !redirectUri ||
      !deps.store.redirectAllowed(client, redirectUri)
    )
      return context.text(
        "This app isn't set up to sign in here. Go back and try connecting it again.",
        400,
      );
    // An error is sent back to the app only when its address is one that cannot be somebody's own
    // page: Claude's apps, or an app on this computer. Otherwise anyone could register an address and
    // use this server's link to send people there.
    const where = describeRedirect(redirectUri);
    const fail = (error: string, description: string) =>
      where.verified || where.local
        ? context.redirect(
            redirectWith(
              redirectUri,
              { error, error_description: description, state: query.state },
              base,
            ),
            302,
          )
        : context.text(
            `This app's request can't be completed: ${description}`,
            400,
          );
    if (query.state && query.state.length > 500)
      return fail("invalid_request", "The state value is too long.");
    if (query.response_type !== "code")
      return fail(
        "unsupported_response_type",
        "Only the code flow is supported.",
      );
    if (
      !query.code_challenge ||
      query.code_challenge_method !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(query.code_challenge)
    )
      return fail(
        "invalid_request",
        "A PKCE challenge using S256 is required.",
      );
    if (query.resource && canonicalResource(query.resource) !== resource)
      return fail("invalid_target", "That is not this server's address.");
    const id = await deps.store.start({
      clientId: client.id,
      redirectUri,
      codeChallenge: query.code_challenge,
      state: query.state,
      resource: query.resource
        ? (canonicalResource(query.resource) ?? undefined)
        : undefined,
    });
    return context.redirect(`/connect?request=${encodeURIComponent(id)}`, 302);
  });

  open.post(
    "/oauth/token",
    bodyLimit({ maxSize: 16 * 1024 }),
    async (context) => {
      if (!tokenLimit(callerOf(context)))
        return oauthError(
          new OAuthError(
            "temporarily_unavailable",
            "Too many requests. Try again in a minute.",
            429,
          ),
        );
      const form = await context.req
        .parseBody()
        .catch(() => ({}) as Record<string, string | File>);
      const text = (key: string) =>
        typeof form[key] === "string" ? (form[key] as string) : "";
      try {
        // Offered only where the deployment named a site. Elsewhere it is an unknown grant type like
        // any other. It comes before `client_id`, which a site has none of: it is known by its
        // secret, and the app its grants are filed under is made from its address.
        if (text("grant_type") === HANDOVER_GRANT && deps.handover) {
          const handover = deps.handover;
          const caller = callerOf(context);
          const note = async (
            type: "handover.signed_in" | "handover.refused",
            payload: Record<string, unknown>,
            userId?: string,
          ) => {
            try {
              await deps.record?.({
                type,
                ...(userId ? { userId } : {}),
                payload,
              });
            } catch (error) {
              console.error(
                JSON.stringify({
                  type: "handover-audit-failed",
                  error: String(error),
                }),
              );
            }
          };
          // One answer for every refusal: what was wrong is on the trail and not in the reply.
          const refused = new OAuthError(
            "invalid_grant",
            "This sign-in was not accepted.",
          );
          let who: HandoverPerson;
          try {
            who = await verifyHandover(
              handover,
              text("assertion"),
              deps.baseUrl,
            );
          } catch (error) {
            if (!(error instanceof HandoverRefused)) throw error;
            await note("handover.refused", {
              reason: "statement_not_verified",
              detail: error.message,
              network: caller,
            });
            throw refused;
          }
          const found = await handover.person(who);
          if ("refused" in found) {
            await note("handover.refused", {
              reason: found.refused,
              provider: who.provider,
              subject: who.subject,
              network: caller,
            });
            throw refused;
          }
          const agentIds: string[] = [];
          for (const agentId of handover.agentIds)
            if (await deps.reachesBot(found.userId, agentId))
              agentIds.push(agentId);
          // None of the listed Bots is still a grant: the person's principal Bot answers on any token of theirs.
          const tokens = await deps.store.grantForSite({
            userId: found.userId,
            site: handover,
            agentIds,
          });
          await note(
            "handover.signed_in",
            {
              site: handover.issuer,
              provider: who.provider,
              subject: who.subject,
              bots: agentIds,
              network: caller,
            },
            found.userId,
          );
          return json(tokens);
        }
        const clientId = text("client_id");
        if (!clientId)
          throw new OAuthError("invalid_client", "client_id is required.", 401);
        const requested = text("resource")
          ? canonicalResource(text("resource"))
          : null;
        if (text("resource") && requested !== resource)
          throw new OAuthError(
            "invalid_target",
            "That is not this server's address.",
          );
        if (text("grant_type") === "authorization_code") {
          if (!text("code") || !text("redirect_uri") || !text("code_verifier"))
            throw new OAuthError(
              "invalid_request",
              "code, redirect_uri and code_verifier are required.",
            );
          return json(
            await deps.store.exchange({
              code: text("code"),
              clientId,
              redirectUri: text("redirect_uri"),
              codeVerifier: text("code_verifier"),
              resource: requested ?? undefined,
            }),
          );
        }
        if (text("grant_type") === "refresh_token") {
          if (!text("refresh_token"))
            throw new OAuthError(
              "invalid_request",
              "refresh_token is required.",
            );
          return json(
            await deps.store.refresh({
              refreshToken: text("refresh_token"),
              clientId,
            }),
          );
        }
        // Offered only where the deployment named a review account. Elsewhere it is an unknown grant
        // type like any other, so nothing tells a caller whether one exists.
        if (text("grant_type") === "password" && deps.review) {
          const review = deps.review;
          const caller = callerOf(context);
          const record = async (
            type: "review.signed_in" | "review.refused",
            payload: Record<string, unknown>,
            userId?: string,
          ) => {
            try {
              await deps.record?.({
                type,
                ...(userId ? { userId } : {}),
                payload,
              });
            } catch (error) {
              console.error(
                JSON.stringify({
                  type: "review-audit-failed",
                  error: String(error),
                }),
              );
            }
          };
          const refuse = async (
            reason: string,
            error: OAuthError,
          ): Promise<never> => {
            await record("review.refused", { reason, network: caller });
            throw error;
          };
          if (passwordFailures.blocked(caller))
            return await refuse(
              "too_many_attempts",
              new OAuthError(
                "temporarily_unavailable",
                "Too many attempts. Try again later.",
                429,
              ),
            );
          // Both are always compared, so a wrong address takes as long as a wrong password.
          const address = sameSecret(
            text("username").trim().toLowerCase(),
            review.email,
          );
          const password = sameSecret(text("password"), review.password);
          if (!address || !password) {
            passwordFailures.fail(caller);
            return await refuse(
              address ? "wrong_password" : "wrong_address",
              new OAuthError(
                "invalid_grant",
                "That email or password is not right.",
              ),
            );
          }
          const userId = await review.userId();
          if (!userId)
            return await refuse(
              "no_such_person",
              new OAuthError(
                "invalid_grant",
                "That email or password is not right.",
              ),
            );
          const agentIds: string[] = [];
          for (const agentId of review.agentIds)
            if (await deps.reachesBot(userId, agentId)) agentIds.push(agentId);
          if (agentIds.length === 0)
            return await refuse(
              "no_bots",
              new OAuthError(
                "invalid_grant",
                "This account has no Bots to talk to.",
              ),
            );
          const tokens = await deps.store.grantDirectly({
            userId,
            clientId,
            agentIds,
            reviewKey: review.key,
          });
          await record(
            "review.signed_in",
            { clientId, bots: agentIds, network: caller },
            userId,
          );
          return json(tokens);
        }
        throw new OAuthError(
          "unsupported_grant_type",
          "Use authorization_code or refresh_token.",
        );
      } catch (error) {
        if (error instanceof OAuthError) return oauthError(error);
        throw error;
      }
    },
  );

  /** RFC 7009. Always answers 200: whether a token existed is not the caller's business. */
  open.post(
    "/oauth/revoke",
    bodyLimit({ maxSize: 16 * 1024 }),
    async (context) => {
      if (!tokenLimit(callerOf(context)))
        return new Response(null, { status: 429, headers: CORS });
      // A refresh token ends its grant. An access token simply lapses within the hour.
      const form = await context.req
        .parseBody()
        .catch(() => ({}) as Record<string, string | File>);
      const token = typeof form.token === "string" ? form.token : "";
      if (token.startsWith("obr_"))
        await deps.store.revokeByRefresh(token).catch(() => undefined);
      return new Response(null, { status: 200, headers: CORS });
    },
  );

  /* ---------------------------- session: what the person's browser talks to ---------------------------- */
  const session = new Hono<{ Variables: AppVariables }>();
  session.use("*", deps.requireUser, bodyLimit({ maxSize: 16 * 1024 }));

  const describe = async (id: string) => {
    const found = await deps.store.pending(id);
    if (!found) return null;
    return { found, where: describeRedirect(found.authorization.redirectUri) };
  };

  session.get("/requests/:id", async (context) => {
    const request = await describe(context.req.param("id"));
    if (!request)
      return context.json(
        {
          error:
            "This request has expired. Go back to the app and connect again.",
        },
        404,
      );
    return context.json({
      client: { name: request.found.client.name, ...request.where },
      expiresAt: request.found.authorization.expiresAt.toISOString(),
    });
  });

  session.post("/requests/:id/approve", async (context) => {
    const input = z
      .strictObject({
        agentIds: z.array(z.string().min(1).max(200)).min(1).max(20),
        canPropose: z.boolean().default(false),
      })
      .safeParse(await context.req.json().catch(() => null));
    if (!input.success)
      return context.json({ error: "Choose at least one Bot." }, 400);
    const owner = context.var.actor.id;
    const refusal = allBotsRefusal(input.data.agentIds);
    if (refusal) return context.json({ error: refusal }, 400);
    for (const agentId of input.data.agentIds)
      if (agentId !== ALL_BOTS && !(await deps.reachesBot(owner, agentId)))
        return context.json({ error: "Choose Bots you can talk to." }, 400);
    const approved = await deps.store.approve(
      context.req.param("id"),
      owner,
      input.data,
    );
    if (!approved)
      return context.json(
        {
          error:
            "This request has expired. Go back to the app and connect again.",
        },
        404,
      );
    return context.json({
      redirectUrl: redirectWith(
        approved.redirectUri,
        { code: approved.code, state: approved.state },
        base,
      ),
    });
  });

  session.post("/requests/:id/deny", async (context) => {
    const denied = await deps.store.deny(context.req.param("id"));
    if (!denied)
      return context.json({ error: "This request has expired." }, 404);
    return context.json({
      redirectUrl: redirectWith(
        denied.redirectUri,
        { error: "access_denied", state: denied.state },
        base,
      ),
    });
  });

  session.get("/grants", async (context) =>
    context.json({
      grants: (await deps.store.grants(context.var.actor.id)).map((grant) => ({
        ...grant,
        createdAt: grant.createdAt.toISOString(),
        lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
      })),
    }),
  );
  session.delete("/grants/:id", async (context) => {
    if (
      !(await deps.store.revoke(context.var.actor.id, context.req.param("id")))
    )
      return context.json({ error: "No such connected app." }, 404);
    return context.body(null, 204);
  });

  return { open, session };
}
