/**
 * Sends the shell commands of the Bots that write trails to the trails site, as they run.
 *
 * WHY. Somebody who has just added a repository to the trails site watches it being read: which
 * folders the Bot listed, which files it opened, what it searched for. The site cannot see any of
 * that. The audit trail can: it records every command a Bot runs on its computer, in full.
 *
 * ONLY THE COMMAND, as the trail holds it: after redaction, and never its output, which the trail
 * does not record either. Only for the Bots named in `TRAILS_FORWARD_BOTS`, whose work is public
 * repositories and nothing else. A Bot not named there is never forwarded, so this is off until
 * somebody names one.
 *
 * NEVER IN THE WAY. It listens after the row is written, sends in the background, and drops what it
 * cannot send. A site that is down costs the view of a run, not the run.
 *
 * THE RUN'S EVENTS, WHEN ASKED FOR. A command says where a Bot looked and not what it found or
 * thought. With `TRAILS_FORWARD_EVENTS=on` the same Bots' routine runs are also sent as the AG-UI
 * events they are: each tool call with its arguments and its result, and what the Bot said. That is
 * more than the audit trail holds, so it is a setting of its own and off unless set. See
 * `createTrailsEventForwarder` for what is sent and what is held back.
 */
import type { AuditTap } from "./audit";
import { scrubCommand } from "./telemetry/scrub";

/** Commands wait this long for others to join them in one request. */
const BATCH_MS = 500;
const BATCH_SIZE = 50;
/** What is still waiting when the site has stopped answering is dropped past this. */
const MAX_WAITING = 500;
const TIMEOUT_MS = 5000;

export type TrailsForwardOptions = {
  /** The trails site's own address, with no path. */
  site: string;
  token: string;
  /** The ids of the Bots whose commands are sent. */
  bots: readonly string[];
  fetch?: typeof fetch;
  /** Told once per failed request. */
  onError?: (error: unknown) => void;
};

/** Reads the three settings from the environment. Null unless all of them are there. */
export function trailsForwardOptions(
  environment: Record<string, string | undefined>,
): TrailsForwardOptions | null {
  const bots = (environment.TRAILS_FORWARD_BOTS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const token = environment.TRAILS_INGEST_TOKEN?.trim();
  const address = environment.TRAILS_MCP_URL?.trim();
  if (!bots.length || !token || !address) return null;
  try {
    return { site: new URL(address).origin, token, bots };
  } catch {
    return null;
  }
}

/**
 * Sends what it is given to one address of the site, a batch at a time and in the order given.
 * `name` is the field the batch is sent under. Things given together are sent together, so the
 * pieces of one tool call never arrive in two requests.
 */
function batcher<T>(
  options: TrailsForwardOptions,
  path: string,
  name: string,
): { add: (...together: T[]) => void; flush: () => Promise<void> } {
  const send = options.fetch ?? fetch;
  const waiting: T[][] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> = Promise.resolve();

  const post = async (batch: T[]) => {
    try {
      const response = await send(`${options.site}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ [name]: batch }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok)
        throw new Error(`The trails site answered ${response.status}.`);
    } catch (error) {
      options.onError?.(error);
    }
  };

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!waiting.length) return sending;
    // One request at a time, so the site receives things in the order they happened. It goes on
    // until nothing waits, which takes in what arrived while a request was out. It must never wait
    // for `flush` from in here: that waits for this very send to end, and nothing is sent again.
    sending = sending.then(async () => {
      while (waiting.length) {
        const batch: T[] = [];
        while (waiting.length && batch.length < BATCH_SIZE)
          batch.push(...(waiting.shift() as T[]));
        await post(batch);
      }
    });
    return sending;
  };

  return {
    add: (...together) => {
      if (!together.length) return;
      if (waiting.length >= MAX_WAITING) waiting.shift();
      waiting.push(together);
      if (waiting.length >= BATCH_SIZE) void flush();
      else timer ??= setTimeout(() => void flush(), BATCH_MS);
    },
    flush,
  };
}

export function createTrailsForwarder(options: TrailsForwardOptions): {
  tap: AuditTap;
  /** Sends what is waiting now. For shutdown and for tests. */
  flush: () => Promise<void>;
} {
  const bots = new Set(options.bots);
  const commands = batcher<{ command: string; shell: string; run?: string }>(
    options,
    "/api/research/commands",
    "commands",
  );

  return {
    tap: (event) => {
      if (event.eventType !== "computer.action_allowed") return;
      const { bot, command } = event.payload;
      if (typeof bot !== "string" || !bots.has(bot)) return;
      if (typeof command !== "string" || !command) return;
      // Whose shell it was typed into: a Bot has one, which stays open, so the site reads each
      // command from the folder the last one left that shell in.
      commands.add({
        command,
        shell: bot,
        ...(event.runId ? { run: event.runId } : {}),
      });
    },
    flush: commands.flush,
  };
}

/** Whether the run's events are sent as well as its commands. Off unless set to `on`. */
export function trailsForwardsEvents(
  environment: Record<string, string | undefined>,
): boolean {
  return environment.TRAILS_FORWARD_EVENTS?.trim().toLowerCase() === "on";
}

/**
 * What a run started by a message is called, when the message opens as one of the Bots' jobs does.
 *
 * WHY. A routine's run is sent with the routine's title, which is how the site says what the run is
 * for. A job can also be started at once, by a message that says what the routine says (see
 * mcp/outline-nudge.ts), and that run has no routine. Its opening words are then its title.
 *
 * ONLY THESE WORDS. What a person writes to a Bot is never sent to the site. So the title is one of
 * the openings below, word for word, and a message that opens any other way has none.
 */
const JOB_OPENINGS = ["Outline what is wanted", "A first trail for an area"];
export function jobLabel(text: string): string | undefined {
  const opening = text.trimStart();
  return JOB_OPENINGS.find((job) => opening.startsWith(`${job}.`));
}

/** One event of a run, as AG-UI streams it. Named by its fields so a test needs no AG-UI type. */
export type RunEvent = { type: string; timestamp?: number } & Record<
  string,
  unknown
>;

/** One event as the site is sent it: whose it was, when, and the event with only the fields kept. */
export type ForwardedRunEvent = {
  bot: string;
  thread: string;
  run: string;
  at: number;
  /** On a run's start only: what its routine is called. */
  title?: string;
  event: RunEvent;
};

/** The longest one string inside a call's arguments or a result may be. A written file is cut here. */
const VALUE_CHARS = 4_000;
/** The longest a result, a message or an argument list may be as a whole. */
const WHOLE_CHARS = 16_000;
/** Calls and messages still arriving that are remembered at once. One that never ends is let go of. */
const MAX_OPEN = 500;
/** The longest a routine's title is sent as. */
const TITLE_CHARS = 120;
const CUT = "… [cut]";

const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most)}${CUT}` : text;

/** Every string in a value scrubbed of what looks like a credential, and cut to a length. */
function held(value: unknown): unknown {
  if (typeof value === "string") return cut(scrubCommand(value), VALUE_CHARS);
  if (Array.isArray(value)) return value.map(held);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, held(inner)]),
    );
  return value;
}

/**
 * Text that may be JSON, scrubbed and cut. JSON is cut value by value so that it is JSON still; if
 * that is too long as a whole, or it was never JSON, it is cut as the text it is.
 */
function heldText(text: string): string {
  try {
    const kept = JSON.stringify(held(JSON.parse(text)));
    if (kept.length <= WHOLE_CHARS) return kept;
  } catch {
    // Not JSON: cut as text.
  }
  return cut(scrubCommand(text), WHOLE_CHARS);
}

/** The arguments of a call that say where it went: a file or folder, or the shell's command. */
const WHERE = new Set([
  "path",
  "file",
  "file_path",
  "filePath",
  "filename",
  "directory",
  "dir",
  "command",
  "cmd",
]);
/** A command that searches, whose output is the files it found. */
const SEARCHES = /(?:^|&&|\|\||;|\||\n)\s*(?:rg|grep)\b/;

/** A call's arguments with only what says where it went, scrubbed and cut; and its command, if it has one. */
function whereOf(argumentsText: string): { kept?: string; command?: string } {
  let given: unknown;
  try {
    given = JSON.parse(argumentsText);
  } catch {
    return {};
  }
  if (!given || typeof given !== "object" || Array.isArray(given)) return {};
  const where: Record<string, string> = {};
  for (const [key, value] of Object.entries(given))
    if (WHERE.has(key) && typeof value === "string" && value)
      where[key] = cut(scrubCommand(value), VALUE_CHARS);
  const command = where.command ?? where.cmd;
  return {
    ...(Object.keys(where).length ? { kept: JSON.stringify(where) } : {}),
    ...(command ? { command } : {}),
  };
}

/**
 * Sends the trails site what it needs to show where the named Bots' runs went in a repository:
 * which files each tool call touched, and when.
 *
 * WHAT IS SENT. A run's start, with what its routine is called, its end and failure; its steps; and each tool call with only the
 * arguments that say where it went: a file, a folder, or the shell's command. One result is sent:
 * what a search printed, because the files it found are nowhere else. Nothing more: not what the
 * Bot said or thought, not what a file held or was given, not what any other tool returned, not the
 * run's input, and no snapshot, state or custom event.
 *
 * WHOLE, NOT IN PIECES. AG-UI streams a call's arguments a few characters at a time. They are kept
 * here and sent once the call has ended, as one start, one piece and one end. That is fewer
 * requests, and it is what lets a credential be found: one split across two pieces is seen by
 * nobody.
 *
 * SCRUBBED AND CUT. Every string is passed through the scrubber Action Recording uses on commands,
 * and cut to a length. That is a net and not a promise: what a search printed is whatever was on
 * the computer. So this is only for Bots whose work is public repositories, as the commands are.
 */
export function createTrailsEventForwarder(options: TrailsForwardOptions): {
  hear: (
    event: RunEvent,
    turn: { agentId: string; threadId: string; runId: string; label?: string },
  ) => void;
  flush: () => Promise<void>;
} {
  const bots = new Set(options.bots);
  const events = batcher<ForwardedRunEvent>(
    options,
    "/api/research/events",
    "events",
  );
  /** A call or a message that has started and not ended, by thread and id. */
  const open = new Map<string, { name?: string; text: string; at: number }>();
  /** The calls whose result is wanted: the searches that have ended and not yet answered. */
  const searched = new Set<string>();
  const keep = (
    key: string,
    piece: NonNullable<ReturnType<typeof open.get>>,
  ) => {
    open.delete(key);
    open.set(key, piece);
    while (open.size > MAX_OPEN) {
      const oldest = open.keys().next().value;
      if (oldest === undefined) break;
      open.delete(oldest);
    }
  };
  const text = (value: unknown) =>
    typeof value === "string" && value ? value : undefined;

  return {
    hear: (event, turn) => {
      if (!bots.has(turn.agentId)) return;
      const at =
        typeof event.timestamp === "number" ? event.timestamp : Date.now();
      // What one event gives rise to is sent together: a call's start, arguments and end.
      const said: ForwardedRunEvent[] = [];
      const say = (kept: RunEvent, when = at) =>
        said.push({
          bot: turn.agentId,
          thread: turn.threadId,
          run: turn.runId,
          at: when,
          event: kept,
        });
      const key = (id: unknown) =>
        text(id) ? `${turn.threadId}:${event.type.split("_")[0]}:${id}` : null;

      try {
        switch (event.type) {
          case "RUN_STARTED":
            say({
              type: event.type,
              threadId: turn.threadId,
              runId: turn.runId,
            });
            // What the routine is called, so the site can say what the run is for.
            if (turn.label && said[0])
              said[0].title = cut(scrubCommand(turn.label), TITLE_CHARS);
            return;
          case "RUN_FINISHED":
            say({
              type: event.type,
              threadId: turn.threadId,
              runId: turn.runId,
            });
            return;
          case "RUN_ERROR":
            // That it failed, and not the words it failed with.
            say({
              type: event.type,
              ...(text(event.code) ? { code: event.code } : {}),
            });
            return;
          case "STEP_STARTED":
          case "STEP_FINISHED":
            if (text(event.stepName))
              say({ type: event.type, stepName: event.stepName });
            return;

          case "TOOL_CALL_START": {
            const id = key(event.toolCallId);
            if (id) keep(id, { name: text(event.toolCallName), text: "", at });
            return;
          }
          case "TOOL_CALL_ARGS": {
            const id = key(event.toolCallId);
            const piece = id ? open.get(id) : undefined;
            if (id && piece && typeof event.delta === "string")
              keep(id, { ...piece, text: piece.text + event.delta });
            return;
          }
          case "TOOL_CALL_END": {
            const id = key(event.toolCallId);
            const piece = id ? open.get(id) : undefined;
            if (!id || !piece?.name) return;
            open.delete(id);
            const toolCallId = event.toolCallId;
            say(
              { type: "TOOL_CALL_START", toolCallId, toolCallName: piece.name },
              piece.at,
            );
            const { kept, command } = whereOf(piece.text);
            if (kept) say({ type: "TOOL_CALL_ARGS", toolCallId, delta: kept });
            say({ type: "TOOL_CALL_END", toolCallId });
            if (command && SEARCHES.test(command)) {
              searched.add(id);
              while (searched.size > MAX_OPEN) {
                const oldest = searched.values().next().value;
                if (oldest === undefined) break;
                searched.delete(oldest);
              }
            }
            return;
          }
          case "TOOL_CALL_RESULT": {
            // Only a search's result is sent: the files it found are in what it printed.
            const id = `${turn.threadId}:TOOL:${String(event.toolCallId)}`;
            if (!text(event.toolCallId) || !searched.delete(id)) return;
            say({
              type: event.type,
              toolCallId: event.toolCallId,
              ...(text(event.messageId) ? { messageId: event.messageId } : {}),
              content:
                typeof event.content === "string"
                  ? heldText(event.content)
                  : heldText(JSON.stringify(event.content ?? null)),
            });
            return;
          }
        }
      } finally {
        events.add(...said);
      }
    },
    flush: events.flush,
  };
}
