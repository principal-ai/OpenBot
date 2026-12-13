import {
  bigint,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { jsonb } from "./json";

/**
 * Conversations kept by SSE runtime mode (`OPENBOT_RUNTIME_MODE=sse`).
 *
 * The runtime's in-memory runner holds every conversation in the server's memory, so a restart empties
 * them while Principal AI's own conversation list survives. These two tables are what the persistent runner
 * saves after each run and replays on the next start. In Intelligence mode nothing writes here:
 * Intelligence keeps the threads.
 *
 * Not tied to `users` on purpose: the runtime's thread owner is an opaque string, and a thread can
 * be owned by the server itself.
 */
export const sseThreads = pgTable(
  "sse_threads",
  {
    threadId: text("thread_id").primaryKey(),
    /** Who may read and continue the thread. The server's own owner is stored as a plain marker. */
    ownerId: text("owner_id").notNull(),
    /** The conversation as the Bot last saw it: what a later turn is seeded from. */
    messages: jsonb("messages")
      .$type<Record<string, unknown>[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("sse_threads_updated_idx").on(table.updatedAt)],
);

export const sseThreadRuns = pgTable(
  "sse_thread_runs",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => sseThreads.threadId, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    agentId: text("agent_id").notNull(),
    parentRunId: text("parent_run_id"),
    /** The run's events, compacted, as a reconnecting browser replays them. */
    events: jsonb("events").$type<Record<string, unknown>[]>().notNull(),
    /** When the run finished, in milliseconds: the order runs replay in. */
    createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.runId] }),
    index("sse_thread_runs_thread_idx").on(table.threadId, table.createdAtMs),
  ],
);
