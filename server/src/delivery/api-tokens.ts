/**
 * A person's tokens for talking to their Bots from outside a browser.
 *
 * The conversation routes (`/api/delivery/conversations`) take a signed-in session, which only a
 * browser or the native app holds. A script, or another agent, has neither. A token is that
 * credential: the person makes one while signed in, names the Bots it is for, and hands it to
 * whatever will speak for them.
 *
 * WHAT A TOKEN CAN DO. Talk to its Bots, and set, list, pause and delete their routines, which live
 * under a conversation (`/conversations/:id/routines`) and go through the same store, limits and
 * audit trail as the Routines page.
 *
 * It may also read which Bots it is for (`/bots`): their names and titles and nothing more, so
 * an app that signed in can show the person who it can talk to before any conversation exists.
 *
 * A token made with "can propose" may also ask its person to create a Bot or add a server
 * (`/proposals`). It creates neither. The person answers each in the app, so it is their action and
 * runs under their rules.
 *
 * WHAT A TOKEN CANNOT DO. It is read on the conversation routes and nowhere else, so it cannot
 * make another token, change a Bot, read the vault or decide an approval. It reaches only the Bots
 * it names, and its person's principal Bot unless it was made for its named Bots only. One made for
 * all of its person's Bots names none of them ({@link ALL_BOTS}) and reaches whichever Bots the
 * person can talk to at the time of each request, so a Bot made later is reached too. It ends on its expiry date, or when the person revokes it. Everything a turn started
 * with it does is still done as the person, under their grants and approvals, exactly as a message
 * typed in the native app is.
 *
 * Only a token's SHA-256 is kept. The token itself is shown once, when it is made.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { PrincipalAIRole } from "../auth/roles";
import type { Database } from "../db/client";
import { apiTokens } from "../db/schema/api-tokens";
import { oauthGrants } from "../db/schema/oauth";

export const API_TOKEN_PREFIX = "obt_";
/**
 * What a token or an app's grant names in place of Bots when it is for all of its person's Bots,
 * the ones made later included. It stands alone in `agentIds`. The guard turns it into the Bots the
 * person can talk to on each request, so everything after the guard reads a list of real Bots.
 *
 * Only a person's own choice puts it there: the token form and the consent screen. A token kept to
 * its named Bots (a public page's), the review account's and a handed-over sign-in never carry it,
 * and it is not expanded for them if one ever did.
 */
export const ALL_BOTS = "*";
/** Whether these are the Bots of a token for all of its person's Bots. */
export const namesAllBots = (agentIds: readonly string[]) =>
  agentIds.includes(ALL_BOTS);
/**
 * Why Bots chosen for a token or a grant cannot be saved, or null when they can: all Bots stands
 * alone, and never goes with "only these Bots".
 */
export function allBotsRefusal(
  agentIds: readonly string[],
  namedBotsOnly = false,
): string | null {
  if (!namesAllBots(agentIds)) return null;
  if (agentIds.length > 1) return "Choose all your Bots, or name the Bots.";
  if (namedBotsOnly)
    return "A token for only its named Bots has to name them. Choose the Bots.";
  return null;
}
const API_TOKEN_BEARER_PREFIX = `Bearer ${API_TOKEN_PREFIX}`;
const API_TOKEN_BEARER = /^Bearer (obt_[A-Za-z0-9_-]{43})$/;
/** The only routes a token is read on, in either spelling of the path. */
const CONVERSATION_PATH =
  /^\/api\/delivery\/(conversations|proposals|bots)(\/.*)?$/;
/** A token's last use is written at most this often. */
const LAST_USED_INTERVAL_MS = 60_000;
/** Live tokens one person may hold at once. */
export const LIVE_TOKENS_PER_PERSON = 20;
export const API_TOKEN_MAX_DAYS = 365;
export const API_TOKEN_DEFAULT_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;
/** Pushed out again each time the server starts, so in practice a machine account's token never lapses. */
const MACHINE_TOKEN_DAYS = 3650;

export type ApiTokenView = {
  id: string;
  label: string;
  agentIds: string[];
  canPropose: boolean;
  namedBotsOnly: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
};

/** What a request carrying a token may reach, set beside `actor` by the guard. */
export type ApiTokenGrant = {
  id: string;
  agentIds: string[];
  canPropose: boolean;
  /** Reaches the Bots it names and never the person's principal Bot. */
  namedBotsOnly?: boolean;
  /** Made for all of its person's Bots. `agentIds` is then every Bot they can talk to right now. */
  allBots?: boolean;
  /** The OAuth grant it was issued under. What an app is counted by, since its token changes every hour. */
  grantId: string | null;
  /**
   * Set for the review account's token. It may chat, a few messages a day, and nothing else: no
   * routines, no proposals. See oauth/review.ts.
   */
  review?: boolean;
  /** The person's principal Bot, when they have one. Always among `agentIds`. */
  principalAgentId?: string;
};

export type ApiTokenStore = ReturnType<typeof createApiTokenStore>;

const digest = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");

type Row = typeof apiTokens.$inferSelect;
const view = (row: Row): ApiTokenView => ({
  id: row.id,
  label: row.label,
  agentIds: row.agentIds,
  canPropose: row.canPropose,
  namedBotsOnly: row.namedBotsOnly,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});

export function createApiTokenStore(
  database: Database,
  options: { now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());
  const live = (userId: string) =>
    and(
      eq(apiTokens.userId, userId),
      isNull(apiTokens.revokedAt),
      gt(apiTokens.expiresAt, now()),
    );
  /**
   * The tokens a person made by hand. Ones an app was issued by signing in are short-lived and many,
   * so they are not listed, not counted against the person's limit, and not revoked one by one: they
   * end with their grant (see `revokeGrant`).
   */
  const madeByHand = (userId: string) =>
    and(live(userId), isNull(apiTokens.grantId));
  return {
    /** A new token, or null when the person already holds as many as one person may. */
    async mint(
      userId: string,
      input: {
        label: string;
        agentIds: string[];
        days: number;
        canPropose?: boolean;
        namedBotsOnly?: boolean;
      },
    ): Promise<{ token: string; view: ApiTokenView } | null> {
      const held = await database
        .select({ id: apiTokens.id })
        .from(apiTokens)
        .where(madeByHand(userId));
      if (held.length >= LIVE_TOKENS_PER_PERSON) return null;
      const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
      const at = now();
      const [row] = await database
        .insert(apiTokens)
        .values({
          id: randomUUID(),
          userId,
          tokenHash: digest(token),
          label: input.label,
          agentIds: [...new Set(input.agentIds)],
          canPropose: input.canPropose === true,
          namedBotsOnly: input.namedBotsOnly === true,
          createdAt: at,
          expiresAt: new Date(at.getTime() + input.days * DAY_MS),
        })
        .returning();
      if (!row) throw new Error("The token was not saved.");
      return { token, view: view(row) };
    },
    /**
     * A token for an app that signed in with OAuth: short-lived, never listed, and ended with its
     * grant. It is the same kind of token otherwise, so it reaches exactly what an API token does.
     */
    async mintForGrant(
      userId: string,
      input: {
        grantId: string;
        label: string;
        agentIds: string[];
        canPropose: boolean;
        ttlMs: number;
      },
    ): Promise<{ token: string; expiresAt: Date }> {
      const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
      const at = now();
      const expiresAt = new Date(at.getTime() + input.ttlMs);
      await database.insert(apiTokens).values({
        id: randomUUID(),
        userId,
        tokenHash: digest(token),
        label: input.label,
        agentIds: [...new Set(input.agentIds)],
        canPropose: input.canPropose,
        grantId: input.grantId,
        createdAt: at,
        expiresAt,
      });
      return { token, expiresAt };
    },
    /** Clears tokens that were issued to apps and lapsed a day ago. Nothing reads them again. */
    async purgeGrantTokens(): Promise<void> {
      await database
        .delete(apiTokens)
        .where(
          and(
            isNotNull(apiTokens.grantId),
            lt(apiTokens.expiresAt, new Date(now().getTime() - DAY_MS)),
          ),
        );
    },
    /** Ends every token issued under a grant, at once. */
    async revokeGrant(grantId: string): Promise<void> {
      await database
        .update(apiTokens)
        .set({ revokedAt: now() })
        .where(
          and(eq(apiTokens.grantId, grantId), isNull(apiTokens.revokedAt)),
        );
    },
    /** The person's live tokens, newest first. Never the tokens themselves. */
    async list(userId: string): Promise<ApiTokenView[]> {
      const rows = await database
        .select()
        .from(apiTokens)
        .where(madeByHand(userId))
        .orderBy(desc(apiTokens.createdAt));
      return rows.map(view);
    },
    /** Ends one of the person's own tokens. False when there was no live one by that id. */
    async revoke(userId: string, id: string): Promise<boolean> {
      const ended = await database
        .update(apiTokens)
        .set({ revokedAt: now() })
        .where(and(live(userId), eq(apiTokens.id, id)))
        .returning({ id: apiTokens.id });
      return ended.length > 0;
    },
    /** Whose token this is and what it reaches, or null for one that is unknown, revoked or expired. */
    async resolve(
      token: string,
    ): Promise<(ApiTokenGrant & { userId: string }) | null> {
      const at = now();
      const [row] = await database
        .select()
        .from(apiTokens)
        .where(
          and(
            eq(apiTokens.tokenHash, digest(token)),
            isNull(apiTokens.revokedAt),
            gt(apiTokens.expiresAt, at),
          ),
        );
      if (!row) return null;
      // A token an app was issued ends with its grant, whatever its own expiry says.
      let review = false;
      if (row.grantId) {
        const [grant] = await database
          .select({ id: oauthGrants.id, reviewKey: oauthGrants.reviewKey })
          .from(oauthGrants)
          .where(
            and(eq(oauthGrants.id, row.grantId), isNull(oauthGrants.revokedAt)),
          );
        if (!grant) return null;
        review = grant.reviewKey !== null;
      }
      const stale = new Date(at.getTime() - LAST_USED_INTERVAL_MS);
      await database
        .update(apiTokens)
        .set({ lastUsedAt: at })
        .where(
          and(
            eq(apiTokens.id, row.id),
            or(isNull(apiTokens.lastUsedAt), lt(apiTokens.lastUsedAt, stale)),
          ),
        );
      return {
        id: row.id,
        userId: row.userId,
        agentIds: row.agentIds,
        canPropose: row.canPropose,
        ...(row.namedBotsOnly ? { namedBotsOnly: true } : {}),
        grantId: row.grantId,
        ...(review ? { review } : {}),
      };
    },
    /**
     * The one token a machine account holds, or none (delivery/machine-account.ts).
     *
     * Its value comes from the deployment's settings and not from here, so the page that uses it and
     * the server are given the same secret. Kept to its named Bots, always. Every other token the
     * account holds is ended, which is how a changed or removed setting ends the one before. It does
     * not lapse by itself: it lasts as long as the setting does.
     */
    async setMachineToken(
      userId: string,
      input: { token: string; agentIds: string[] } | null,
    ): Promise<void> {
      const at = now();
      const hash = input ? digest(input.token) : null;
      if (hash) {
        const [held] = await database
          .select({ userId: apiTokens.userId })
          .from(apiTokens)
          .where(eq(apiTokens.tokenHash, hash));
        // A person's own token, copied into the setting, would go on standing in for that person.
        if (held && held.userId !== userId)
          throw new Error(
            "MACHINE_ACCOUNT_TOKEN is a token somebody already holds. Make a new value for it.",
          );
      }
      await database
        .update(apiTokens)
        .set({ revokedAt: at })
        .where(
          and(
            eq(apiTokens.userId, userId),
            isNull(apiTokens.revokedAt),
            ...(hash ? [ne(apiTokens.tokenHash, hash)] : []),
          ),
        );
      if (!input || !hash) return;
      // Strangers talk through this one, so it names its Bots and is never for all of them.
      const agentIds = [...new Set(input.agentIds)].filter(
        (id) => id !== ALL_BOTS,
      );
      const expiresAt = new Date(at.getTime() + MACHINE_TOKEN_DAYS * DAY_MS);
      await database
        .insert(apiTokens)
        .values({
          id: randomUUID(),
          userId,
          tokenHash: hash,
          label: "Machine account",
          agentIds,
          namedBotsOnly: true,
          createdAt: at,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: apiTokens.tokenHash,
          set: { agentIds, namedBotsOnly: true, revokedAt: null, expiresAt },
          setWhere: eq(apiTokens.userId, userId),
        });
    },
    /**
     * Whether a Bot answers strangers: one of its person's live tokens names it and is kept to its
     * named Bots, which is how a token behind a public page is made. What such a Bot is asked comes
     * from whoever found the page, so it must not be able to set anything up as its person.
     */
    async answersStrangers(userId: string, agentId: string): Promise<boolean> {
      const rows = await database
        .select({ agentIds: apiTokens.agentIds })
        .from(apiTokens)
        .where(and(live(userId), eq(apiTokens.namedBotsOnly, true)));
      return rows.some((row) => row.agentIds.includes(agentId));
    },
  };
}

export type ApiTokenVariables = AppVariables & { apiToken?: ApiTokenGrant };

/**
 * The guard in front of the delivery routes: a signed-in session, or on the conversation routes a
 * token.
 *
 * A request that offers a token is answered as a token and only as one: it never falls back to a
 * cookie the same request also carries, so a refusal means the token. The person is read fresh on
 * every request, so someone an administrator has removed loses their tokens with their sign-in.
 */
export function createTokenOrUser(deps: {
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  /** Absent where tokens are not offered: every token is then refused. */
  tokens?: Pick<ApiTokenStore, "resolve">;
  /**
   * The person's principal Bot, which every token of theirs reaches whatever Bots it was made for:
   * it is the Bot they are always talking to, and a token made before they had one would otherwise
   * never get it. Absent, or null: tokens reach what they name and nothing more. Never asked for a
   * token made for its named Bots only.
   */
  principalBot?(userId: string): Promise<string | null>;
  /**
   * Every Bot the person can talk to, for a token made for all of their Bots. Asked on each request,
   * so a Bot made a minute ago is reached and one they lost is not. Absent: such a token reaches
   * no Bot but the principal one.
   */
  allBots?(userId: string): Promise<string[]>;
  person(userId: string): Promise<
    | {
        id: string;
        email: string;
        name: string | null;
        image: string | null;
        role: PrincipalAIRole;
        revoked: boolean;
      }
    | undefined
  >;
}): MiddlewareHandler<{ Variables: ApiTokenVariables }> {
  return async (context, next) => {
    const header = context.req.header("authorization");
    if (!header?.startsWith(API_TOKEN_BEARER_PREFIX))
      return deps.requireUser(context, next);
    const refuse = () =>
      context.json({ error: "This token is not accepted." }, 401);
    // Both spellings of the path, as the gates do: Hono routes on the decoded one.
    const paths = [context.req.path, new URL(context.req.url).pathname];
    if (!deps.tokens || !paths.every((path) => CONVERSATION_PATH.test(path)))
      return refuse();
    const token = API_TOKEN_BEARER.exec(header)?.[1];
    const grant = token ? await deps.tokens.resolve(token) : null;
    if (!grant) return refuse();
    const person = await deps.person(grant.userId);
    if (!person || person.revoked) return refuse();
    if (person.role !== "admin" && person.role !== "user") return refuse();
    context.set("actor", {
      id: person.id,
      email: person.email,
      name: person.name,
      image: person.image,
      role: person.role,
    });
    // Asked after the person is known to be allowed in. A failure here costs them that one Bot, not the request.
    const principal = grant.namedBotsOnly
      ? null
      : await deps.principalBot?.(person.id).catch(() => null);
    // Never for a token kept to its named Bots or the review account's, whatever its row says.
    const all =
      namesAllBots(grant.agentIds) && !grant.namedBotsOnly && !grant.review;
    const named = all
      ? ((await deps.allBots?.(person.id).catch(() => [])) ?? [])
      : grant.agentIds.filter((id) => id !== ALL_BOTS);
    context.set("apiToken", {
      id: grant.id,
      agentIds:
        principal && !named.includes(principal) ? [principal, ...named] : named,
      ...(all ? { allBots: true } : {}),
      ...(principal ? { principalAgentId: principal } : {}),
      canPropose: grant.canPropose,
      ...(grant.namedBotsOnly ? { namedBotsOnly: true } : {}),
      grantId: grant.grantId,
      ...(grant.review ? { review: true } : {}),
    });
    await next();
  };
}
