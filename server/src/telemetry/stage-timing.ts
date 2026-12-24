/**
 * Where the time of one piece of work went, when that work is spread over several modules.
 *
 * WHY. A turn's `turn-timing` line says building the Bot takes seconds, and building the Bot is
 * four loads in three files. Passing a timer through each would change every signature between
 * them, so the timer rides the async context: `timedStages` opens it, any `stage` awaited beneath
 * it is timed, and one line is logged when the work ends. A `stage` with no timer open just runs.
 *
 * Milliseconds and the fields the caller gives, which are ids: nothing anybody said is written.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const open = new AsyncLocalStorage<Record<string, number>>();
/** When the open timer began, kept beside its stages and never logged. */
const BEGAN = "began";

/** Runs `work`, timing each `stage` beneath it, and logs one line of `type` whether it returns or throws. */
export async function timedStages<T>(
  type: string,
  fields: Record<string, string>,
  work: () => Promise<T>,
): Promise<T> {
  const began = Date.now();
  const stages: Record<string, number> = { [BEGAN]: began };
  try {
    return await open.run(stages, work);
  } finally {
    delete stages[BEGAN];
    console.info(
      JSON.stringify({
        type,
        ...fields,
        totalMs: Date.now() - began,
        ...stages,
      }),
    );
  }
}

/** Times `work` under `name` if a timer is open. A stage timed twice is summed. */
export async function stage<T>(
  name: string,
  work: () => Promise<T> | T,
): Promise<T> {
  const stages = open.getStore();
  if (!stages) return work();
  const at = Date.now();
  try {
    return await work();
  } finally {
    stages[`${name}Ms`] = (stages[`${name}Ms`] ?? 0) + Date.now() - at;
  }
}

/**
 * Notes how long the work has run so far, under `name`, if a timer is open. For a step that wraps
 * what follows it and so cannot be a `stage`, such as the middleware that signs a request in.
 */
/** Keeps a time measured elsewhere, under `name`, if a timer is open: one taken before it opened. */
export function noted(name: string, ms: number): void {
  const stages = open.getStore();
  if (stages) stages[`${name}Ms`] = Math.round(ms);
}

export function reached(name: string): void {
  const stages = open.getStore();
  if (stages && stages[BEGAN] !== undefined)
    stages[`${name}AtMs`] = Date.now() - stages[BEGAN];
}
