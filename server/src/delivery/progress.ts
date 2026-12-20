/**
 * What a turn in progress is doing, for an app that follows a message it sent while it waits.
 *
 * An app is not on the connection the turn runs on: it sends a message and asks where it has got
 * to, by polling or over the message's event stream. Without this, "running" is all it can be told
 * until the reply lands. This is never a source of truth. It is written at most once every
 * `everyMs`, a write that fails is dropped, and the thread's history is what the turn did.
 */
import type { DeliveryProgress } from "./types";

/** The newest calls are the ones a person is waiting on; older ones scroll off. */
const MAX_TOOLS = 20;
/** Arguments past this are left out: the name still says what the Bot is doing. */
const MAX_ARGS_CHARS = 2_000;
/** The end of a long reply is the part still being written. */
const MAX_TEXT_CHARS = 8_000;

export function createProgressReporter(
  write: (progress: DeliveryProgress) => Promise<unknown>,
  everyMs = 1_000,
) {
  const tools: DeliveryProgress["tools"] = [];
  let text = "";
  let dirty = false;
  let stopped = false;
  let lastWrite = 0;
  let writing: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (stopped || !dirty || writing) return;
    const wait = lastWrite + everyMs - Date.now();
    if (wait > 0) {
      // A call that starts inside the quiet second is still written, since the tool may run long.
      timer ??= setTimeout(() => {
        timer = undefined;
        flush();
      }, wait);
      return;
    }
    dirty = false;
    lastWrite = Date.now();
    writing = Promise.resolve(
      write({
        tools: tools.map((tool) => ({ ...tool })),
        ...(text ? { text } : {}),
      }),
    )
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        writing = null;
        flush();
      });
  };

  return {
    tool(call: { id: string; name: string; args?: Record<string, unknown> }) {
      const args =
        call.args && JSON.stringify(call.args).length <= MAX_ARGS_CHARS
          ? call.args
          : undefined;
      const next = { id: call.id, name: call.name, ...(args ? { args } : {}) };
      const at = tools.findIndex((tool) => tool.id === call.id);
      if (at >= 0) tools[at] = next;
      else tools.push(next);
      if (tools.length > MAX_TOOLS) tools.splice(0, tools.length - MAX_TOOLS);
      dirty = true;
      flush();
    },
    text(soFar: string) {
      text = soFar.slice(-MAX_TEXT_CHARS);
      dirty = true;
      flush();
    },
    /** Ends reporting and waits out a write in flight, so it cannot land after the turn's outcome. */
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await writing;
    },
  };
}
