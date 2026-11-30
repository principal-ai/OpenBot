import { desc, eq, lt } from "drizzle-orm";
import type { Database } from "./db/client";
import { sseThreadRuns, sseThreads } from "./db/schema";

/**
 * Where SSE mode keeps its conversations between restarts.
 *
 * Postgres cannot store a NUL character in text or in JSON, and two things here can hold one: the
 * runtime's own "server" thread owner is the string `"\0server"`, and a tool's output can contain
 * binary. The owner is stored under a plain marker and mapped back, and message content has any NUL
 * replaced before it is written.
 */

/** The runtime's owner for a thread nobody in particular owns (`ɵSERVER_THREAD_OWNER`). */
const RUNTIME_SERVER_OWNER = "\u0000server";
const STORED_SERVER_OWNER = "$server-owner";

const encodeOwner = (ownerId: string) =>
  ownerId === RUNTIME_SERVER_OWNER ? STORED_SERVER_OWNER : ownerId;
const decodeOwner = (ownerId: string) =>
  ownerId === STORED_SERVER_OWNER ? RUNTIME_SERVER_OWNER : ownerId;

/** A copy of `value` that Postgres will accept as jsonb: no NUL in any string. */
export function scrubForJson<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, item) =>
      typeof item === "string" ? item.replaceAll("\u0000", "�") : item,
    ),
  ) as T;
}

export type PersistedRun = {
  runId: string;
  agentId: string;
  parentRunId: string | null;
  events: Record<string, unknown>[];
  createdAtMs: number;
};

export type PersistedThread = {
  threadId: string;
  ownerId: string;
  /** The conversation as the Bot last saw it. */
  messages: Record<string, unknown>[];
  /** Oldest first, the order they replay in. */
  runs: PersistedRun[];
};

export type ThreadStore = {
  /** Save one finished run, and the conversation as it now stands. Idempotent per run. */
  save(input: {
    threadId: string;
    ownerId: string;
    messages: Record<string, unknown>[];
    run: PersistedRun;
  }): Promise<void>;
  load(threadId: string): Promise<PersistedThread | undefined>;
  /** The most recently used threads, newest first. */
  recentThreadIds(limit: number): Promise<string[]>;
  delete(threadId: string): Promise<void>;
  /** Delete every thread whose last run was before `cutoffMs`, with its runs. Returns how many. */
  pruneOlderThan(cutoffMs: number): Promise<number>;
};

export function createSseThreadStore(database: Database): ThreadStore {
  return {
    async save({ threadId, ownerId, messages, run }) {
      const safeMessages = scrubForJson(messages);
      const safeEvents = scrubForJson(run.events);
      await database.transaction(async (transaction) => {
        // The owner is set by the thread's first run and never moved by a later one.
        await transaction
          .insert(sseThreads)
          .values({
            threadId,
            ownerId: encodeOwner(ownerId),
            messages: safeMessages,
          })
          .onConflictDoUpdate({
            target: sseThreads.threadId,
            set: { messages: safeMessages, updatedAt: new Date() },
          });
        await transaction
          .insert(sseThreadRuns)
          .values({
            threadId,
            runId: run.runId,
            agentId: run.agentId,
            parentRunId: run.parentRunId,
            events: safeEvents,
            createdAtMs: run.createdAtMs,
          })
          .onConflictDoUpdate({
            target: [sseThreadRuns.threadId, sseThreadRuns.runId],
            set: { events: safeEvents, createdAtMs: run.createdAtMs },
          });
      });
    },

    async load(threadId) {
      const [thread] = await database
        .select()
        .from(sseThreads)
        .where(eq(sseThreads.threadId, threadId))
        .limit(1);
      if (!thread) return undefined;
      const runs = await database
        .select()
        .from(sseThreadRuns)
        .where(eq(sseThreadRuns.threadId, threadId))
        .orderBy(sseThreadRuns.createdAtMs, sseThreadRuns.runId);
      return {
        threadId,
        ownerId: decodeOwner(thread.ownerId),
        messages: thread.messages,
        runs: runs.map((run) => ({
          runId: run.runId,
          agentId: run.agentId,
          parentRunId: run.parentRunId,
          events: run.events,
          createdAtMs: run.createdAtMs,
        })),
      };
    },

    async recentThreadIds(limit) {
      const rows = await database
        .select({ threadId: sseThreads.threadId })
        .from(sseThreads)
        .orderBy(desc(sseThreads.updatedAt))
        .limit(limit);
      return rows.map((row) => row.threadId);
    },

    async delete(threadId) {
      await database
        .delete(sseThreads)
        .where(eq(sseThreads.threadId, threadId));
    },

    async pruneOlderThan(cutoffMs) {
      const removed = await database
        .delete(sseThreads)
        .where(lt(sseThreads.updatedAt, new Date(cutoffMs)))
        .returning({ threadId: sseThreads.threadId });
      return removed.length;
    },
  };
}
