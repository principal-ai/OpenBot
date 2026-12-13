/**
 * Local stand-in for the few Intelligence-platform methods Principal AI's headless
 * turn runner uses, for `OPENBOT_RUNTIME_MODE=sse`.
 *
 * Thread history comes from the runtime's in-memory runner, which holds the
 * live state of every conversation the person has had since this server
 * started. Locks are process-local: this is a single-server mode, and the TTL
 * is the backstop if a turn never releases one. No network calls are made.
 *
 * What this does not do is outlive the process. The runner keeps threads in
 * memory, so a restart starts every conversation's history empty. Principal AI's
 * channel store keeps the durable record.
 */

/** The part of the runtime's in-memory runner this reads. */
export type LocalThreadReader = {
  /** Read a conversation back into memory first, where the runner keeps them on disk. */
  ensureLoaded?(threadId: string): Promise<void>;
  getThreadMessages(
    threadId: string,
    scope: { ownerId: string },
  ): ReadonlyArray<Record<string, unknown>>;
};

type ThreadHistoryMessage = {
  id: string;
  role: string;
  content?: unknown;
  activityType?: string;
  toolCalls?: { id: string; name: string; args: string }[];
  toolCallId?: string;
};

type Lock = { runId: string; expiresAt: number };

/** A message as the runner holds it (AG-UI) to the shape a headless turn seeds from. */
function toHistoryMessage(
  message: Record<string, unknown>,
): ThreadHistoryMessage {
  const calls = Array.isArray(message.toolCalls)
    ? (message.toolCalls as Record<string, unknown>[])
    : undefined;
  return {
    id: String(message.id),
    role: String(message.role),
    ...(message.content !== undefined ? { content: message.content } : {}),
    ...(typeof message.activityType === "string"
      ? { activityType: message.activityType }
      : {}),
    ...(calls
      ? {
          toolCalls: calls.map((call) => {
            const fn = (call.function ?? {}) as Record<string, unknown>;
            return {
              id: String(call.id),
              name: String(fn.name ?? call.name ?? ""),
              args: String(fn.arguments ?? call.args ?? ""),
            };
          }),
        }
      : {}),
    ...(typeof message.toolCallId === "string"
      ? { toolCallId: message.toolCallId }
      : {}),
  };
}

/**
 * @param threads The runner that holds the conversations. A function, because the
 *   runtime that owns it is built after this is.
 */
export function createLocalIntelligence(
  threads: () => LocalThreadReader,
  now: () => number = Date.now,
) {
  // One lock per thread, as the platform has: a second turn on the same thread is
  // refused whatever its run id, and only the holder can renew or release.
  const locks = new Map<string, Lock>();

  const held = (threadId: string): Lock | undefined => {
    const lock = locks.get(threadId);
    if (lock && lock.expiresAt <= now()) {
      locks.delete(threadId);
      return undefined;
    }
    return lock;
  };

  return {
    async getOrCreateThread(params: {
      threadId: string;
      userId: string;
      agentId: string;
      learningContainerId?: string;
    }) {
      return { id: params.threadId };
    },

    async getThreadMessages(params: {
      threadId: string;
      userId: string;
    }): Promise<{ messages: ThreadHistoryMessage[] }> {
      // Only the thread's own owner reads it; anyone else gets an empty thread.
      await threads().ensureLoaded?.(params.threadId);
      const messages = threads().getThreadMessages(params.threadId, {
        ownerId: params.userId,
      });
      return { messages: messages.map(toHistoryMessage) };
    },

    async ɵacquireThreadLock(params: {
      threadId: string;
      runId: string;
      userId: string;
      agentId: string;
      ttlSeconds?: number;
      learningContainerId?: string;
      analyticsContext?: Record<string, unknown>;
    }) {
      const existing = held(params.threadId);
      if (existing && existing.runId !== params.runId) {
        throw new Error(
          `Thread ${params.threadId} already has a running turn.`,
        );
      }
      locks.set(params.threadId, {
        runId: params.runId,
        expiresAt: now() + (params.ttlSeconds ?? 60) * 1000,
      });
      return { threadId: params.threadId, runId: params.runId };
    },

    async ɵrenewThreadLock(params: {
      threadId: string;
      runId: string;
      ttlSeconds: number;
    }) {
      const existing = held(params.threadId);
      if (!existing || existing.runId !== params.runId) {
        throw new Error(`No lock held for ${params.threadId}.`);
      }
      locks.set(params.threadId, {
        runId: params.runId,
        expiresAt: now() + params.ttlSeconds * 1000,
      });
      return { ttlSeconds: params.ttlSeconds };
    },

    async ɵcleanupThreadLock(params: { threadId: string; runId: string }) {
      // Releasing a lock somebody else now holds would free their turn's thread.
      if (locks.get(params.threadId)?.runId === params.runId) {
        locks.delete(params.threadId);
      }
    },

    async ɵrecordRunStop(_params: {
      threadId: string;
      runId: string;
      userId: string;
      agentId: string;
      signal?: AbortSignal;
    }) {
      // Nothing to record outside the platform.
    },
  };
}
