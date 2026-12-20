import { expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createDeliveryRoutes } from "../src/delivery/routes";

type Row = {
  id: string;
  ownerUserId: string;
  channelId: string;
  agentId: string;
  state: string;
  error: string | null;
  progress?: { tools: { id: string; name: string }[]; text?: string } | null;
};

/** The routes over a message row the test moves on by hand, as a turn on another instance would. */
function fixture(options: { watched?: boolean } = {}) {
  const row: Row = {
    id: "m1",
    ownerUserId: "owner",
    channelId: "ch",
    agentId: "bot",
    state: "queued",
    error: null,
  };
  const watchers = new Set<() => void>();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    const id = context.req.header("x-user");
    if (!id) return context.json({ error: "Authentication required." }, 401);
    context.set("actor", { id, email: `${id}@example.test`, role: "user" });
    await next();
  };
  const routes = new Hono().route(
    "/api/delivery",
    createDeliveryRoutes({
      requireUser,
      store: {
        inbox: async (id: string) => (id === row.id ? { ...row } : null),
      } as never,
      router: { receiveNative: async () => ({ queued: true, id: row.id }) },
      scopeFor: async () => null,
      listConversations: async () => ({ channels: [], nextCursor: null }),
      history: async () => ({ messages: [] }),
      ...(options.watched === false
        ? {}
        : {
            watchMessage: (id: string, onChange: () => void) => {
              if (id !== row.id) throw new Error("watched another message");
              watchers.add(onChange);
              return () => watchers.delete(onChange);
            },
          }),
    }),
  );
  return {
    row,
    watchers,
    open: (user = "owner", path = "/conversations/ch/messages/m1/events") =>
      routes.request(`/api/delivery${path}`, { headers: { "x-user": user } }),
    /** Changes the row and says so, as the store does after a write. */
    move(change: Partial<Row>) {
      Object.assign(row, change);
      for (const watcher of [...watchers]) watcher();
    },
  };
}

/** Reads server-sent events off a response as they arrive. */
function events(response: Response) {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    /** The next event's data, parsed, or null once the stream has ended. Comments are skipped. */
    async next(): Promise<Record<string, unknown> | null> {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const lines = block.split("\n");
          const data = lines
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          expect(lines).toContain("event: state");
          return JSON.parse(data);
        }
        const { done, value } = await reader.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    },
  };
}

test("a message's event stream says each change as it happens and ends with the turn", async () => {
  const { open, move, watchers } = fixture();
  const response = await open();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const stream = events(response);

  expect(await stream.next()).toEqual({
    id: "m1",
    agentId: "bot",
    state: "queued",
    error: null,
  });

  move({ state: "running" });
  expect(await stream.next()).toMatchObject({ state: "running" });

  move({ progress: { tools: [{ id: "c1", name: "list_trails" }] } });
  expect(await stream.next()).toMatchObject({
    state: "running",
    progress: { tools: [{ id: "c1", name: "list_trails" }] },
  });

  move({
    progress: { tools: [{ id: "c1", name: "list_trails" }], text: "There" },
  });
  expect(await stream.next()).toMatchObject({ progress: { text: "There" } });

  // What the store does at the end of a turn: the outcome, and the progress gone.
  move({ state: "sent", progress: null });
  expect(await stream.next()).toEqual({
    id: "m1",
    agentId: "bot",
    state: "sent",
    error: null,
  });
  expect(await stream.next()).toBeNull();
  // Nothing is left listening once the stream is over.
  expect(watchers.size).toBe(0);
});

test("a wake-up that changes nothing sends nothing", async () => {
  const { open, move } = fixture();
  const stream = events(await open());
  expect(await stream.next()).toMatchObject({ state: "queued" });
  move({});
  move({ state: "failed", error: "The agent turn failed." });
  expect(await stream.next()).toEqual({
    id: "m1",
    agentId: "bot",
    state: "failed",
    error: "The agent turn failed.",
  });
  expect(await stream.next()).toBeNull();
});

test("a message already over is said once and the stream ends", async () => {
  const { open, row } = fixture();
  row.state = "sent";
  const stream = events(await open());
  expect(await stream.next()).toMatchObject({ state: "sent" });
  expect(await stream.next()).toBeNull();
});

test("with nothing to tell it of a change, the stream finds one by polling", async () => {
  const { open, row } = fixture({ watched: false });
  const stream = events(await open());
  expect(await stream.next()).toMatchObject({ state: "queued" });
  row.state = "sent";
  expect(await stream.next()).toMatchObject({ state: "sent" });
  expect(await stream.next()).toBeNull();
});

test("only the person who sent a message may follow it, in its own conversation", async () => {
  const { open, watchers } = fixture();
  expect((await open("someone-else")).status).toBe(404);
  expect(
    (await open("owner", "/conversations/other/messages/m1/events")).status,
  ).toBe(404);
  expect(
    (await open("owner", "/conversations/ch/messages/none/events")).status,
  ).toBe(404);
  expect(watchers.size).toBe(0);
});
