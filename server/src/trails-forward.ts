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
 */
import type { AuditTap } from "./audit";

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

export function createTrailsForwarder(options: TrailsForwardOptions): {
  tap: AuditTap;
  /** Sends what is waiting now. For shutdown and for tests. */
  flush: () => Promise<void>;
} {
  const send = options.fetch ?? fetch;
  const bots = new Set(options.bots);
  const waiting: { command: string; shell: string; run?: string }[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> = Promise.resolve();

  const post = async (batch: typeof waiting) => {
    try {
      const response = await send(`${options.site}/api/research/commands`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ commands: batch }),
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
    // One request at a time, so the site receives commands in the order they ran. It goes on until
    // nothing waits, which takes in what arrived while a request was out. It must never wait for
    // `flush` from in here: that waits for this very send to end, and nothing is sent again.
    sending = sending.then(async () => {
      while (waiting.length) await post(waiting.splice(0, BATCH_SIZE));
    });
    return sending;
  };

  return {
    tap: (event) => {
      if (event.eventType !== "computer.action_allowed") return;
      const { bot, command } = event.payload;
      if (typeof bot !== "string" || !bots.has(bot)) return;
      if (typeof command !== "string" || !command) return;
      if (waiting.length >= MAX_WAITING) waiting.shift();
      // Whose shell it was typed into: a Bot has one, which stays open, so the site reads each
      // command from the folder the last one left that shell in.
      waiting.push({
        command,
        shell: bot,
        ...(event.runId ? { run: event.runId } : {}),
      });
      if (waiting.length >= BATCH_SIZE) void flush();
      else timer ??= setTimeout(() => void flush(), BATCH_MS);
    },
    flush,
  };
}
