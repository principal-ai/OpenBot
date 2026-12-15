/**
 * Keeps what OAuth needs: the apps that registered, the sign-in attempts, and what people granted.
 *
 * Every secret here (a code, a refresh token) is stored only as its SHA-256 and is shown once. A code
 * is single-use and short-lived, and must be redeemed with the PKCE verifier that matches the
 * challenge it was started with, by the same app, to the same address. A refresh token rotates every
 * time it is used, and one presented a second time ends its whole grant, since that means a copy
 * leaked. Access tokens are ordinary API tokens (delivery/api-tokens.ts), so what an app can reach is
 * what an API token can reach, and nothing more.
 */
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import {
  oauthAuthorizations,
  oauthClients,
  oauthGrants,
} from "../db/schema/oauth";
import type { ApiTokenStore } from "../delivery/api-tokens";
import { redirectIsRegistered } from "./redirects";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long an app's access token lasts. Claude refreshes ahead of it. */
export const ACCESS_TTL_MS = 60 * MINUTE;
/** How long a refresh token lasts after its last use. */
export const REFRESH_TTL_MS = 30 * DAY;
/** How long a person has to answer the consent screen. */
const REQUEST_TTL_MS = 15 * MINUTE;
/** How long a code can be redeemed after approval. */
const CODE_TTL_MS = 10 * MINUTE;
/** Apps that registered and were never used are dropped after this long. */
const UNUSED_CLIENT_DAYS = 2;
/** Registrations kept at once. Anyone may register, so this bounds what they can fill. */
export const MAX_CLIENTS = 1000;

export class OAuthError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "invalid_client"
      | "invalid_grant"
      | "invalid_target"
      | "unsupported_grant_type"
      | "temporarily_unavailable",
    description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = (prefix: string) =>
  `${prefix}${randomBytes(32).toString("base64url")}`;

/** The PKCE challenge for a verifier, as RFC 7636's S256 defines it. */
export const challengeFor = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type OAuthStore = ReturnType<typeof createOAuthStore>;

export function createOAuthStore(
  database: Database,
  tokens: Pick<
    ApiTokenStore,
    "mintForGrant" | "revokeGrant" | "purgeGrantTokens"
  >,
  options: { now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());

  async function issue(grant: {
    id: string;
    userId: string;
    clientName: string;
    agentIds: string[];
    canPropose: boolean;
  }) {
    const access = await tokens.mintForGrant(grant.userId, {
      grantId: grant.id,
      label: `${grant.clientName} (connected app)`,
      agentIds: grant.agentIds,
      canPropose: grant.canPropose,
      ttlMs: ACCESS_TTL_MS,
    });
    return {
      access_token: access.token,
      token_type: "Bearer" as const,
      expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    };
  }

  /** Opens a grant for an app and returns its first tokens. The caller has decided it may have one. */
  async function open(input: {
    userId: string;
    clientId: string;
    clientName: string;
    agentIds: string[];
    canPropose: boolean;
    /** Only the review account's grant has one. See review.ts. */
    reviewKey?: string;
  }) {
    const refresh = secret("obr_");
    const grantId = `grant_${randomUUID()}`;
    const at = now();
    await database.insert(oauthGrants).values({
      id: grantId,
      userId: input.userId,
      clientId: input.clientId,
      clientName: input.clientName,
      agentIds: input.agentIds,
      canPropose: input.canPropose,
      reviewKey: input.reviewKey ?? null,
      refreshHash: sha(refresh),
      refreshExpiresAt: new Date(at.getTime() + REFRESH_TTL_MS),
      lastUsedAt: at,
    });
    await database
      .update(oauthClients)
      .set({ lastUsedAt: at })
      .where(eq(oauthClients.id, input.clientId));
    return {
      ...(await issue({
        id: grantId,
        userId: input.userId,
        clientName: input.clientName,
        agentIds: input.agentIds,
        canPropose: input.canPropose,
      })),
      refresh_token: refresh,
    };
  }

  return {
    /** Registers an app. The caller has already checked its addresses. */
    async registerClient(input: { name: string; redirectUris: string[] }) {
      const at = now();
      /** Apps with no live grant. Anyone may register, so these are what can be cleared to make room. */
      const withoutGrant = notExists(
        database
          .select({ id: oauthGrants.id })
          .from(oauthGrants)
          .where(
            and(
              eq(oauthGrants.clientId, oauthClients.id),
              isNull(oauthGrants.revokedAt),
              gt(oauthGrants.refreshExpiresAt, at),
            ),
          ),
      );
      await database
        .delete(oauthClients)
        .where(
          and(
            lt(
              oauthClients.createdAt,
              new Date(at.getTime() - UNUSED_CLIENT_DAYS * DAY),
            ),
            withoutGrant,
          ),
        );
      const held = await database
        .select({ id: oauthClients.id })
        .from(oauthClients)
        .limit(MAX_CLIENTS);
      if (held.length >= MAX_CLIENTS) {
        // Full: the oldest apps nobody holds a grant for go, rather than turning the next person away.
        const oldest = await database
          .select({ id: oauthClients.id })
          .from(oauthClients)
          .where(withoutGrant)
          .orderBy(asc(oauthClients.createdAt))
          .limit(100);
        if (oldest.length === 0)
          throw new OAuthError(
            "temporarily_unavailable",
            "Too many apps are connected. Try again later.",
            503,
          );
        await database.delete(oauthClients).where(
          inArray(
            oauthClients.id,
            oldest.map((row) => row.id),
          ),
        );
      }
      const id = `oc_${randomUUID()}`;
      await database
        .insert(oauthClients)
        .values({ id, name: input.name, redirectUris: input.redirectUris });
      return { id, createdAt: at };
    },

    async client(id: string) {
      const [row] = await database
        .select()
        .from(oauthClients)
        .where(eq(oauthClients.id, id));
      return row ?? null;
    },

    /** Starts a sign-in: remembers what the app asked for while the person decides. Returns its handle. */
    async start(input: {
      clientId: string;
      redirectUri: string;
      codeChallenge: string;
      state?: string;
      resource?: string;
    }) {
      const id = secret("oa_");
      // Sign-in attempts anyone can start are cleared once they have lapsed.
      await database
        .delete(oauthAuthorizations)
        .where(
          lt(oauthAuthorizations.expiresAt, new Date(now().getTime() - DAY)),
        );
      await database.insert(oauthAuthorizations).values({
        id,
        clientId: input.clientId,
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
        state: input.state ?? null,
        resource: input.resource ?? null,
        expiresAt: new Date(now().getTime() + REQUEST_TTL_MS),
      });
      return id;
    },

    /** A sign-in still waiting for the person's answer, with its app. */
    async pending(id: string) {
      const [row] = await database
        .select({
          authorization: oauthAuthorizations,
          client: oauthClients,
        })
        .from(oauthAuthorizations)
        .innerJoin(
          oauthClients,
          eq(oauthAuthorizations.clientId, oauthClients.id),
        )
        .where(
          and(
            eq(oauthAuthorizations.id, id),
            isNull(oauthAuthorizations.codeHash),
            gt(oauthAuthorizations.expiresAt, now()),
          ),
        );
      return row ?? null;
    },

    /** Records the person's yes and returns the code to hand back to the app, once. */
    async approve(
      id: string,
      userId: string,
      grant: { agentIds: string[]; canPropose: boolean },
    ) {
      const code = secret("oc_code_");
      const [row] = await database
        .update(oauthAuthorizations)
        .set({
          userId,
          agentIds: [...new Set(grant.agentIds)],
          canPropose: grant.canPropose,
          codeHash: sha(code),
          expiresAt: new Date(now().getTime() + CODE_TTL_MS),
        })
        .where(
          and(
            eq(oauthAuthorizations.id, id),
            isNull(oauthAuthorizations.codeHash),
            gt(oauthAuthorizations.expiresAt, now()),
          ),
        )
        .returning();
      if (!row) return null;
      return { code, redirectUri: row.redirectUri, state: row.state };
    },

    /** The person's no. The attempt is dropped, and the app is told where to be sent back. */
    async deny(id: string) {
      const [row] = await database
        .delete(oauthAuthorizations)
        .where(
          and(
            eq(oauthAuthorizations.id, id),
            isNull(oauthAuthorizations.codeHash),
          ),
        )
        .returning();
      return row ? { redirectUri: row.redirectUri, state: row.state } : null;
    },

    /** Trades a code for tokens. The code, the app, the address and the verifier must all agree. */
    async exchange(input: {
      code: string;
      clientId: string;
      redirectUri: string;
      codeVerifier: string;
      resource?: string;
    }) {
      const invalid = () =>
        new OAuthError("invalid_grant", "That code is not valid. Start again.");
      await this.purge();
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier))
        throw invalid();
      // Used first, in one statement, so two requests with the same code cannot both succeed.
      const [row] = await database
        .update(oauthAuthorizations)
        .set({ usedAt: now() })
        .where(
          and(
            eq(oauthAuthorizations.codeHash, sha(input.code)),
            isNull(oauthAuthorizations.usedAt),
            gt(oauthAuthorizations.expiresAt, now()),
          ),
        )
        .returning();
      if (
        !row?.userId ||
        !row.agentIds ||
        row.clientId !== input.clientId ||
        row.redirectUri !== input.redirectUri ||
        !sameText(challengeFor(input.codeVerifier), row.codeChallenge) ||
        (input.resource && row.resource && input.resource !== row.resource)
      )
        throw invalid();
      const client = await this.client(row.clientId);
      if (!client) throw invalid();
      return open({
        userId: row.userId,
        clientId: row.clientId,
        clientName: client.name,
        agentIds: row.agentIds,
        canPropose: row.canPropose,
      });
    },

    /**
     * A grant with no consent screen behind it, for the one account a deployment lets sign in with a
     * password (see review.ts). The route has checked the password and chosen the Bots.
     */
    async grantDirectly(input: {
      userId: string;
      clientId: string;
      agentIds: string[];
      reviewKey: string;
    }) {
      await this.purge();
      const client = await this.client(input.clientId);
      if (!client)
        throw new OAuthError("invalid_client", "This app is not known.", 401);
      // One review session at a time: signing in again replaces the one before.
      await this.endReviewGrants(null);
      return open({
        reviewKey: input.reviewKey,
        userId: input.userId,
        clientId: client.id,
        clientName: client.name,
        agentIds: [...new Set(input.agentIds)],
        canPropose: false,
      });
    },

    /**
     * A grant for a person another site of ours signed in and handed over (see handover.ts). The
     * route has verified the site's statement, found the person and chosen the Bots.
     *
     * The site is an app like any other where the person looks: it is listed in Settings under its
     * name and ended there. It registers nothing, so it is given an id made from its address, the
     * same one every time. One grant a person and site: a new one ends the one before, so a site
     * that asks again each time its token lapses does not leave a trail of live grants.
     */
    async grantForSite(input: {
      userId: string;
      site: { issuer: string; name: string };
      agentIds: string[];
    }) {
      await this.purge();
      const clientId = `site_${sha(input.site.issuer).slice(0, 32)}`;
      await database
        .insert(oauthClients)
        .values({ id: clientId, name: input.site.name, redirectUris: [] })
        .onConflictDoUpdate({
          target: oauthClients.id,
          set: { name: input.site.name },
        });
      const before = await database
        .select({ id: oauthGrants.id })
        .from(oauthGrants)
        .where(
          and(
            eq(oauthGrants.userId, input.userId),
            eq(oauthGrants.clientId, clientId),
            isNull(oauthGrants.revokedAt),
          ),
        );
      for (const grant of before) await this.endGrant(grant.id);
      return open({
        userId: input.userId,
        clientId,
        clientName: input.site.name,
        agentIds: [...new Set(input.agentIds)],
        canPropose: false,
      });
    },

    /** A new access token for a refresh token, which is replaced. A second use of the old one ends the grant. */
    async refresh(input: { refreshToken: string; clientId: string }) {
      const dead = () =>
        new OAuthError(
          "invalid_grant",
          "This connection has ended. Connect again.",
        );
      const hash = sha(input.refreshToken);
      const [grant] = await database
        .select()
        .from(oauthGrants)
        .where(
          or(
            eq(oauthGrants.refreshHash, hash),
            eq(oauthGrants.previousRefreshHash, hash),
          ),
        );
      if (!grant || grant.clientId !== input.clientId || grant.revokedAt)
        throw dead();
      if (grant.refreshHash !== hash) {
        // The token this one replaced was used again: a copy exists somewhere it should not.
        await this.endGrant(grant.id);
        throw dead();
      }
      if (grant.refreshExpiresAt <= now()) throw dead();
      const next = secret("obr_");
      const at = now();
      const [rotated] = await database
        .update(oauthGrants)
        .set({
          refreshHash: sha(next),
          previousRefreshHash: hash,
          lastUsedAt: at,
          refreshExpiresAt: new Date(at.getTime() + REFRESH_TTL_MS),
        })
        .where(
          and(
            eq(oauthGrants.id, grant.id),
            eq(oauthGrants.refreshHash, hash),
            isNull(oauthGrants.revokedAt),
          ),
        )
        .returning({ id: oauthGrants.id });
      if (!rotated) {
        // Two requests presented the same refresh token at once. Only one may have it, so the grant ends.
        await this.endGrant(grant.id);
        throw dead();
      }
      return {
        ...(await issue({
          id: grant.id,
          userId: grant.userId,
          clientName: grant.clientName,
          agentIds: grant.agentIds,
          canPropose: grant.canPropose,
        })),
        refresh_token: next,
      };
    },

    /** What a person has let apps do, newest first. */
    async grants(userId: string) {
      return database
        .select({
          id: oauthGrants.id,
          clientName: oauthGrants.clientName,
          agentIds: oauthGrants.agentIds,
          canPropose: oauthGrants.canPropose,
          createdAt: oauthGrants.createdAt,
          lastUsedAt: oauthGrants.lastUsedAt,
        })
        .from(oauthGrants)
        .where(
          and(
            eq(oauthGrants.userId, userId),
            // The review account's grant is configuration, so it is not shown here.
            isNull(oauthGrants.reviewKey),
            isNull(oauthGrants.revokedAt),
            gt(oauthGrants.refreshExpiresAt, now()),
          ),
        )
        .orderBy(desc(oauthGrants.createdAt));
    },

    /**
     * Ends the review account's grants, all of them or every one but those opened under `keep`.
     * Run when the server starts with the settings it has, so removing or changing them ends access.
     */
    async endReviewGrants(keep: string | null) {
      const live = await database
        .select({ id: oauthGrants.id, reviewKey: oauthGrants.reviewKey })
        .from(oauthGrants)
        .where(
          and(isNotNull(oauthGrants.reviewKey), isNull(oauthGrants.revokedAt)),
        );
      for (const grant of live)
        if (keep === null || grant.reviewKey !== keep)
          await this.endGrant(grant.id);
    },

    /**
     * Counts one message against a review grant's day. False when the day's messages are used up, in
     * which case nothing is counted. One statement, so two sends at once cannot both take the last.
     */
    async countReviewMessage(grantId: string, perDay: number) {
      const today = now().toISOString().slice(0, 10);
      const counted = await database
        .update(oauthGrants)
        .set({
          reviewDay: today,
          reviewCount: sql`case when ${oauthGrants.reviewDay} = ${today} then ${oauthGrants.reviewCount} + 1 else 1 end`,
        })
        .where(
          and(
            eq(oauthGrants.id, grantId),
            isNotNull(oauthGrants.reviewKey),
            isNull(oauthGrants.revokedAt),
            or(
              isNull(oauthGrants.reviewDay),
              ne(oauthGrants.reviewDay, today),
              lt(oauthGrants.reviewCount, perDay),
            ),
          ),
        )
        .returning({ id: oauthGrants.id });
      return counted.length > 0;
    },

    /** Ends a grant and every token it issued. False when the person has no such live grant. */
    async revoke(userId: string, id: string): Promise<boolean> {
      const [row] = await database
        .select({ id: oauthGrants.id })
        .from(oauthGrants)
        .where(
          and(
            eq(oauthGrants.id, id),
            eq(oauthGrants.userId, userId),
            // Configuration ends the review account's grant, not a request from the app.
            isNull(oauthGrants.reviewKey),
            isNull(oauthGrants.revokedAt),
          ),
        );
      if (!row) return false;
      await this.endGrant(id);
      return true;
    },

    /** Clears what nothing will read again: lapsed tokens, and grants ended or expired a week ago. */
    async purge() {
      try {
        await tokens.purgeGrantTokens();
        await database
          .delete(oauthGrants)
          .where(
            or(
              lt(oauthGrants.revokedAt, new Date(now().getTime() - 7 * DAY)),
              lt(
                oauthGrants.refreshExpiresAt,
                new Date(now().getTime() - 7 * DAY),
              ),
            ),
          );
      } catch {
        // Housekeeping never fails a sign-in.
      }
    },

    /** Ends the grant a refresh token belongs to, for an app that asks to disconnect. */
    async revokeByRefresh(refreshToken: string) {
      const [grant] = await database
        .select({ id: oauthGrants.id })
        .from(oauthGrants)
        .where(eq(oauthGrants.refreshHash, sha(refreshToken)));
      if (grant) await this.endGrant(grant.id);
    },

    async endGrant(id: string) {
      await database
        .update(oauthGrants)
        .set({ revokedAt: now() })
        .where(and(eq(oauthGrants.id, id), isNull(oauthGrants.revokedAt)));
      await tokens.revokeGrant(id);
    },

    /** The app's own address check, kept beside the store that holds its registered ones. */
    redirectAllowed(client: { redirectUris: string[] }, requested: string) {
      return redirectIsRegistered(requested, client.redirectUris);
    },
  };
}
