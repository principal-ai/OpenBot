import { and, eq } from "drizzle-orm";
import {
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import { credentials as credentialRows } from "../db/schema";
import {
  type GithubTokens,
  GithubGrantEndedError,
  refreshGithubTokens,
} from "./github-oauth";
import type { IdentityLink } from "./types";

/**
 * A GitHub access token for one person, renewed when it has run out.
 *
 * Connecting GitHub stores the person's access token, its refresh token and when each expires. A
 * GitHub App's user tokens last hours, so a token stored at connect time stops working the same day.
 * This is the one place that hands one out: a Bot acting as a person asks here, and gets either a
 * token that works or a refusal that says what the person has to do.
 */

/** Why a person has to connect GitHub before a Bot can act as them on it. */
export class GithubLinkRequiredError extends Error {
  readonly reason: "not-connected" | "reconnect";

  constructor(reason: "not-connected" | "reconnect") {
    super(
      reason === "not-connected"
        ? "Connect your GitHub account to use Bots. You can do that on the Connections page."
        : "Your GitHub connection needs renewing. Reconnect it on the Connections page.",
    );
    this.name = "GithubLinkRequiredError";
    this.reason = reason;
  }
}

/** Renew a minute before the stated expiry, so a token never runs out in the middle of a request. */
const EXPIRY_SKEW_MS = 60_000;

/** What `spend` hands the work: the stored secret, and a way to replace it inside the same lock. */
export type SpendableSecret = {
  encryptedValue: string;
  rewrite: (encryptedValue: string) => Promise<void>;
};

/**
 * Where the encrypted tokens live. Narrow on purpose, so the renewal rules can be tested without a
 * database and the database part stays a few lines.
 */
export type GithubTokenVault = {
  /** The stored secret, or null when the credential is gone or revoked. No lock. */
  read(credentialId: string): Promise<string | null>;
  /**
   * Runs `work` holding a row lock on the credential, so two requests cannot both spend one refresh
   * token. GitHub rotates it on every use, and the second request would present a dead one. The work
   * gets null when the credential is gone or revoked.
   */
  spend<T>(
    credentialId: string,
    work: (secret: SpendableSecret | null) => Promise<T>,
  ): Promise<T>;
  revoke(credentialId: string): Promise<void>;
};

export type GithubLinks = {
  identitiesFor(userId: string): Promise<IdentityLink[]>;
  markNeedsReconnect(linkId: string): Promise<void>;
};

export type GithubTokenDeps = {
  clientId: string;
  clientSecret: string;
  encryptionKey: string;
  links: GithubLinks;
  vault: GithubTokenVault;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

function parseTokens(plaintext: string): GithubTokens {
  const value = JSON.parse(plaintext) as Partial<GithubTokens>;
  if (typeof value.accessToken !== "string" || !value.accessToken) {
    throw new Error("Stored GitHub tokens are unreadable");
  }
  return {
    accessToken: value.accessToken,
    refreshToken: value.refreshToken ?? null,
    expiresAt: value.expiresAt ?? null,
    refreshTokenExpiresAt: value.refreshTokenExpiresAt ?? null,
  };
}

function stillGood(tokens: GithubTokens, now: Date): boolean {
  // A token with no expiry is one the app was set up not to expire.
  if (!tokens.expiresAt) return true;
  return Date.parse(tokens.expiresAt) - EXPIRY_SKEW_MS > now.getTime();
}

function canRenew(tokens: GithubTokens, now: Date): boolean {
  if (!tokens.refreshToken) return false;
  if (!tokens.refreshTokenExpiresAt) return true;
  return Date.parse(tokens.refreshTokenExpiresAt) > now.getTime();
}

export type GithubTokenService = ReturnType<typeof createGithubTokenService>;

export function createGithubTokenService(deps: GithubTokenDeps) {
  const now = deps.now ?? (() => new Date());

  async function connectionFor(userId: string): Promise<{
    linkId: string;
    credentialId: string;
  }> {
    const links = await deps.links.identitiesFor(userId);
    const link = links.find((candidate) => candidate.provider === "github");
    if (!link) throw new GithubLinkRequiredError("not-connected");
    if (link.status !== "active" || !link.credentialId) {
      throw new GithubLinkRequiredError("reconnect");
    }
    return { linkId: link.id, credentialId: link.credentialId };
  }

  /** The connection is over: mark it so the person is asked to connect again, and say so. */
  async function ended(linkId: string, credentialId: string): Promise<never> {
    await deps.vault.revoke(credentialId);
    await deps.links.markNeedsReconnect(linkId);
    throw new GithubLinkRequiredError("reconnect");
  }

  return {
    /**
     * A GitHub access token that works for this person right now.
     *
     * Throws {@link GithubLinkRequiredError} when they have not connected GitHub, or when GitHub no
     * longer honours their connection. Any other failure (GitHub unreachable, a bad client secret)
     * leaves their connection exactly as it was and is thrown as it came.
     */
    async tokenFor(userId: string): Promise<string> {
      const { linkId, credentialId } = await connectionFor(userId);

      // The common case reads without a lock: the stored token has not run out.
      const stored = await deps.vault.read(credentialId);
      if (stored === null) return ended(linkId, credentialId);
      const current = parseTokens(
        await decryptSecret(deps.encryptionKey, stored),
      );
      if (stillGood(current, now())) return current.accessToken;

      const outcome = await deps.vault.spend(credentialId, async (secret) => {
        if (!secret) return { kind: "ended" as const };
        // Read again under the lock: a request that waited here may find the token already renewed.
        const locked = parseTokens(
          await decryptSecret(deps.encryptionKey, secret.encryptedValue),
        );
        if (stillGood(locked, now())) {
          return { kind: "token" as const, token: locked.accessToken };
        }
        if (!canRenew(locked, now()) || !locked.refreshToken) {
          return { kind: "ended" as const };
        }
        let renewed: GithubTokens;
        try {
          renewed = await refreshGithubTokens(
            {
              clientId: deps.clientId,
              clientSecret: deps.clientSecret,
              refreshToken: locked.refreshToken,
            },
            deps.fetchImpl,
            now(),
          );
        } catch (error) {
          if (error instanceof GithubGrantEndedError) {
            return { kind: "ended" as const };
          }
          throw error;
        }
        // The old refresh token is spent. Store its replacement before anything else, inside this lock.
        await secret.rewrite(
          await encryptSecret(deps.encryptionKey, JSON.stringify(renewed)),
        );
        return { kind: "token" as const, token: renewed.accessToken };
      });

      if (outcome.kind === "ended") return ended(linkId, credentialId);
      return outcome.token;
    },
  };
}

/** The vault over the credentials table. The lock is a row lock held for one transaction. */
export function createGithubTokenVault(
  database: Database,
  credentials: Pick<CredentialStore, "updateSecret" | "revoke">,
): GithubTokenVault {
  return {
    async read(credentialId) {
      const [row] = await database
        .select({
          encryptedValue: credentialRows.encryptedValue,
          revokedAt: credentialRows.revokedAt,
        })
        .from(credentialRows)
        .where(eq(credentialRows.id, credentialId))
        .limit(1);
      return !row || row.revokedAt ? null : row.encryptedValue;
    },
    async spend(credentialId, work) {
      return database.transaction(async (transaction) => {
        const [row] = await transaction
          .select({
            encryptedValue: credentialRows.encryptedValue,
            revokedAt: credentialRows.revokedAt,
          })
          .from(credentialRows)
          .where(and(eq(credentialRows.id, credentialId)))
          .for("update");
        if (!row || row.revokedAt) return work(null);
        return work({
          encryptedValue: row.encryptedValue,
          // In this transaction, so it commits with the lock. On its own connection it would wait
          // for a lock only this transaction can release.
          rewrite: (encryptedValue) =>
            credentials.updateSecret(credentialId, encryptedValue, transaction),
        });
      });
    },
    async revoke(credentialId) {
      await credentials.revoke(credentialId);
    },
  };
}
