/**
 * Read the routine runs that did not succeed, say why each one stopped, and show what it was doing.
 *
 *   DATABASE_URL=... bun scripts/routine-failures.ts [hours=24] [routine id prefix]
 *
 * Read-only. The first step of looking into a failure: the cause is named from the evidence a run
 * leaves behind, not from its error text alone, because the text can be wrong about what happened
 * (a run that ran out of time once read "The Bot stopped before it finished answering"). Then the
 * last tools the run asked for are listed, from `model_calls.tools`, so what it was in the middle of
 * is in front of you.
 *
 * Calls are matched to a run by the routine and the run's start and finish; the `run_id` on a call
 * is the chat run, not the routine's.
 */
import postgres from "postgres";
import { TURN_LIMITS } from "@principal-ai/toolkit/limits";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL.");
  process.exit(1);
}
const hours = Number(process.argv[2] ?? 24) || 24;
const prefix = process.argv[3] ?? "";

type Run = {
  id: string;
  routine_id: string;
  title: string | null;
  started_at: Date;
  finished_at: Date | null;
  status: "succeeded" | "failed" | "skipped" | "waiting";
  error: string | null;
};

/** What kind of stop it was. Order matters: the most specific evidence first. */
export function causeOf(
  run: Pick<Run, "status" | "error">,
  seconds: number | null,
): string {
  const error = run.error ?? "";
  if (run.status === "skipped")
    return "restarted: the server went away mid-turn (a deploy or a crash)";
  const limitSeconds = TURN_LIMITS.turnTimeoutMs / 1000;
  if (/was stopped after \d+s/.test(error))
    return "time limit: ran out of time";
  if (
    seconds !== null &&
    seconds >= limitSeconds - 5 &&
    /stopped before it finished/.test(error)
  )
    return `time limit: ran out of time (${limitSeconds}s). Older builds report this as "stopped before it finished answering"`;
  if (/continuation limit/.test(error))
    return "tool-round limit: used all of its tool rounds";
  if (/turned down the request|provider/i.test(error))
    return "model provider refused the request";
  if (/stopped before it finished/.test(error))
    return "the stream ended with no answer, before the time limit (look at the provider and the Bot's host)";
  return "other";
}

const sql = postgres(url, { max: 1, connect_timeout: 15 });
try {
  const runs = await sql<Run[]>`
    select r.id, r.routine_id, ro.title, r.started_at, r.finished_at, r.status, r.error
    from routine_runs r join routines ro on ro.id = r.routine_id
    where r.status in ('failed', 'skipped')
      and r.started_at > now() - make_interval(hours => ${hours})
      and r.routine_id like ${`${prefix}%`}
    order by r.started_at`;

  const byCause = new Map<string, number>();
  for (const run of runs) {
    const seconds = run.finished_at
      ? Math.round(
          (run.finished_at.getTime() - run.started_at.getTime()) / 1000,
        )
      : null;
    const cause = causeOf(run, seconds);
    byCause.set(cause, (byCause.get(cause) ?? 0) + 1);
    const calls = await sql<
      {
        created_at: Date;
        input_tokens: number | null;
        output_tokens: number | null;
        tools: { name: string; input: string }[];
      }[]
    >`
      select created_at, input_tokens, output_tokens, tools from model_calls
      where initiator_id = ${run.routine_id}
        and created_at between ${run.started_at} and ${run.finished_at ?? new Date()}
      order by created_at`;
    console.log(
      `\n${run.started_at.toISOString().slice(0, 16)}Z  ${run.title ?? run.routine_id}  ${run.status}  ${seconds ?? "?"}s  ${calls.length} calls`,
    );
    console.log(`  cause: ${cause}`);
    if (run.error) console.log(`  error: ${run.error.slice(0, 120)}`);
    for (const call of calls.slice(-3))
      for (const tool of call.tools)
        console.log(
          `  last: ${call.created_at.toISOString().slice(11, 19)} ${tool.name} ${tool.input.replace(/\s+/g, " ").slice(0, 100)}`,
        );
  }
  console.log(`\n${runs.length} runs in ${hours}h`);
  for (const [cause, n] of [...byCause].sort((a, b) => b[1] - a[1]))
    console.log(`  ${n}  ${cause}`);
} finally {
  await sql.end();
}
