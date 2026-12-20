/**
 * Hearing that a message an app sent has moved on, for the app's event stream.
 *
 * A turn runs on whichever instance claimed it from the queue, which is rarely the one holding the
 * app's open stream. So a change to the message's row is said aloud through Postgres, and every
 * instance hears it.
 *
 * The payload is the message's id and nothing more. The row stays the truth: a listener reads it
 * again. A notification is a latency optimisation, never a delivery mechanism, and a stream that
 * misses one finds the change at its next poll.
 */
import { sql } from "drizzle-orm";
import postgres from "postgres";
import type { Database } from "../db/client";

export const DELIVERY_MESSAGE_TOPIC = "openbot_delivery_message";

/** Best effort: the write it follows has already happened and must not fail on this. */
export const announceMessageChanged = (
  db: Pick<Database, "execute">,
  id: string,
) =>
  Promise.resolve(
    db.execute(sql`select pg_notify(${DELIVERY_MESSAGE_TOPIC}, ${id})`),
  ).then(
    () => undefined,
    () => undefined,
  );

export type MessageWatch = {
  /** Calls `onChange` each time the message may have changed, until the returned function is called. */
  watch(id: string, onChange: () => void): () => void;
  stop(): Promise<void>;
};

/**
 * On its own connection, because `LISTEN` holds one for the life of the subscription: taken from
 * the pool, it would be a connection the rest of the server never gets back.
 */
export function createMessageWatch(databaseUrl: string): MessageWatch {
  const watchers = new Map<string, Set<() => void>>();
  const tell = (listeners: Iterable<() => void>) => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // One stream's mistake is not a reason to leave the others unheard.
      }
    }
  };
  const connection = postgres(databaseUrl, { max: 1 });
  void connection
    .listen(
      DELIVERY_MESSAGE_TOPIC,
      (id) => tell([...(watchers.get(id) ?? [])]),
      // Listening has begun, or begun again after the connection dropped. Anything may have
      // changed while nobody was listening, so everyone looks.
      () => tell([...watchers.values()].flatMap((set) => [...set])),
    )
    .catch((error) => {
      console.error(
        JSON.stringify({
          type: "delivery-message-listen-failed",
          note: "An app's event stream follows its message by polling instead of at once.",
          error: String(error),
        }),
      );
    });
  return {
    watch(id, onChange) {
      const set = watchers.get(id) ?? new Set();
      watchers.set(id, set);
      set.add(onChange);
      return () => {
        set.delete(onChange);
        if (set.size === 0 && watchers.get(id) === set) watchers.delete(id);
      };
    },
    stop: async () => {
      await connection.end();
    },
  };
}
