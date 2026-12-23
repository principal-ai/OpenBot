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

/** Runs `work`, timing each `stage` beneath it, and logs one line of `type` whether it returns or throws. */
export async function timedStages<T>(
  type: string,
  fields: Record<string, string>,
  work: () => Promise<T>,
): Promise<T> {
  const stages: Record<string, number> = {};
  const began = Date.now();
  try {
    return await open.run(stages, work);
  } finally {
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
