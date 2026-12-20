import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./core";
import { jsonb } from "./json";

/**
 * A person's tokens for talking to their Bots from outside a browser (delivery/api-tokens.ts).
 *
 * A token stands in for the person on the conversation routes under `/api/delivery/conversations`
 * and nowhere else, and only for the Bots it names. Only its SHA-256 is kept, so a token is shown
 * once, when it is made. It ends at `expires_at`, or earlier when the person revokes it.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(),
    /** The Bots this token may talk to. Never empty: a token for every Bot is not offered. */
    agentIds: jsonb("agent_ids").$type<string[]>().notNull(),
    /**
     * Whether this token may put a proposal in front of its person: a Bot to create, or a server to
     * add. It never makes either itself. The person answers each one in the app, and only then is
     * anything created (see `token_proposals`).
     */
    canPropose: boolean("can_propose").notNull().default(false),
    /**
     * Whether this token reaches the Bots it names and no other. Without it a token also reaches its
     * person's principal Bot, which can hand a question to their other Bots. A token that sits behind
     * something strangers use, like a public page's chat, is made with this, so that losing it costs
     * the Bots it names and nothing else.
     */
    namedBotsOnly: boolean("named_bots_only").notNull().default(false),
    /**
     * The OAuth grant this token was issued under, when an app got it by signing in rather than the
     * person making it by hand. Those are short-lived, so they are kept out of the person's own list
     * and ended with the grant (see `oauth_grants`).
     */
    grantId: text("grant_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("api_tokens_user_idx").on(table.userId, table.createdAt)],
);

/**
 * What a token has asked its person to create, waiting for their answer.
 *
 * A token cannot create a Bot or add a server. It files one of these, the person sees it in
 * Settings, and pressing Create makes the browser call the same endpoint the New Bot form calls, so
 * every rule and audit row that applies to a person applies here. The row then records what came of
 * it, which is what the token reads back.
 */
export const tokenProposals = pgTable(
  "token_proposals",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The token that filed it. Kept as text and not a key: ending a token must not erase its asks. */
    tokenId: text("token_id").notNull(),
    kind: text("kind")
      .$type<
        | "bot"
        | "mcp_server"
        | "bot_edit"
        | "bot_tools"
        | "bot_model"
        | "bot_isolated"
        | "bot_browser"
        | "bot_delete"
        | "bot_audience"
      >()
      .notNull(),
    /** What was proposed, as the card shows it. Never a credential. */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status")
      .$type<"pending" | "approved" | "declined" | "expired">()
      .notNull()
      .default("pending"),
    /** What the person's answer came to: the sentence the card recorded, and the Bot's id when made. */
    result: jsonb("result").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    index("token_proposals_user_idx").on(
      table.userId,
      table.status,
      table.createdAt,
    ),
    index("token_proposals_token_idx").on(table.tokenId, table.createdAt),
  ],
);
