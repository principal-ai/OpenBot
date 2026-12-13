import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { users } from "./core";
import { jsonb } from "./json";

/**
 * Apps that connect to Principal AI by address with OAuth, such as Claude (delivery/oauth.ts).
 *
 * Principal AI is the authorization server for its own `/mcp`. An app registers itself, sends the person
 * to a consent screen where they choose which Bots it may reach, and gets a short-lived access token
 * (an API token, see `api_tokens.grant_id`) and a refresh token. None of this lets an app do more
 * than an API token already may.
 */

/** An app that registered itself. Anyone can, so a client proves nothing: the consent screen says what it is. */
export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Exact addresses a code may be sent to. Never matched loosely. */
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

/**
 * One sign-in attempt by an app: what it asked for, then what the person agreed to. The code is kept
 * only as a hash, is single-use, and lapses after ten minutes.
 */
export const oauthAuthorizations = pgTable(
  "oauth_authorizations",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    state: text("state"),
    resource: text("resource"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Set when the person approves. */
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    agentIds: jsonb("agent_ids").$type<string[]>(),
    canPropose: boolean("can_propose").notNull().default(false),
    codeHash: text("code_hash").unique(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [index("oauth_authorizations_client_idx").on(table.clientId)],
);

/**
 * What a person let an app do, kept until they take it back. The refresh token rotates on every use,
 * and one that is used twice ends the whole grant, because that means a copy was stolen.
 */
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    /** The app's name when it was approved, so a later rename cannot make a grant look like another app. */
    clientName: text("client_name").notNull(),
    agentIds: jsonb("agent_ids").$type<string[]>().notNull(),
    canPropose: boolean("can_propose").notNull().default(false),
    refreshHash: text("refresh_hash").notNull().unique(),
    previousRefreshHash: text("previous_refresh_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    refreshExpiresAt: timestamp("refresh_expires_at", {
      withTimezone: true,
    }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * Set on the one grant a deployment's review account signs in with, and only there. It is a
     * fingerprint of the settings that allowed it, so changing them ends the grant. Such a grant is
     * never listed in the app and is ended only by configuration. See oauth/review.ts.
     */
    reviewKey: text("review_key"),
    /** The day, as YYYY-MM-DD in UTC, that `reviewCount` counts messages for. */
    reviewDay: text("review_day"),
    reviewCount: integer("review_count").notNull().default(0),
  },
  (table) => [index("oauth_grants_user_idx").on(table.userId, table.createdAt)],
);
