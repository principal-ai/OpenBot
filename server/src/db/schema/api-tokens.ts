import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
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
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("api_tokens_user_idx").on(table.userId, table.createdAt)],
);
