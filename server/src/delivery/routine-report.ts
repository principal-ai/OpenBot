import { TURN_LIMITS } from "@principal-ai/toolkit/limits";
import type { RunUsage } from "../db/schema";

/**
 * How routines ran over a window of hours, added up for a page that shows it: by Bot and hour, and
 * by routine. What the reader's key gives of routines (bot-reader.ts), and all it gives.
 *
 * WHY HERE AND NOT IN THE PAGE. The page is another site of ours with no way into this database,
 * and should have none: it would be tied to these tables. So the adding up is done on this side and
 * only figures leave.
 *
 * WHAT NEVER LEAVES. A run's error is an operator's (see `routine_runs.error`): it can be a status
 * code, a JSON body or a stack. Only what kind of stop it was is sent, never the text. Nor is a
 * routine's instruction, its owner or its channel.
 *
 * Pure: the rows are handed in, so this is tested without a database.
 */

/** A routine, as far as the report needs it. */
export type ReportRoutine = {
  id: string;
  title: string | null;
  agentId: string;
  enabled: boolean;
  maxMinutes: number | null;
};

/** One firing in the window. */
export type ReportRun = {
  routineId: string;
  startedAt: Date;
  finishedAt: Date | null;
  /** Null while it is in flight. */
  status: "succeeded" | "failed" | "skipped" | "waiting" | null;
  error: string | null;
  usage: RunUsage | null;
};

/** What kind of stop a failed run was. */
export type RunStop = "timeLimit" | "toolLimit" | "silent" | "other";

/** Failed runs by the kind of stop. `other` is the rest, so the four add up to the failures. */
export type StopCounts = Record<RunStop, number>;

/**
 * The kind of stop, from what a failed run leaves behind. The same evidence, in the same order, as
 * `scripts/routine-failures.ts` reads: the text alone can be wrong about a run that ran out of time
 * (older builds said "stopped before it finished answering"), so how long it took is asked too.
 */
export function stopOf(
  error: string | null,
  seconds: number | null,
  limitSeconds: number,
): RunStop {
  const said = error ?? "";
  if (/stopped after \d+s/.test(said)) return "timeLimit";
  if (
    seconds !== null &&
    seconds >= limitSeconds - 5 &&
    /stopped before it finished/.test(said)
  )
    return "timeLimit";
  if (/continuation limit/.test(said)) return "toolLimit";
  if (/finished without saying anything/i.test(said)) return "silent";
  return "other";
}

type Counts = {
  succeeded: number;
  failed: number;
  skipped: number;
  stops: StopCounts;
  /** Input and output tokens together. Cached input is a part of input, not on top of it. */
  tokens: number;
};

/** One Bot's routines in one hour: the runs that started in it. */
export type ReportHour = Counts & {
  /** The Bot's id. */
  bot: string;
  /** When the hour began. */
  hour: string;
  /** Routines with a run that started in it. */
  ran: number;
};

/** One routine over the whole window. */
export type ReportRoutineRow = Counts & {
  id: string;
  title: string;
  /** The Bot's id. */
  bot: string;
  enabled: boolean;
  /** The time limit a run of it has. */
  limitSeconds: number;
  /** Of the runs that finished and were not skipped. Zero when none did. */
  medianSeconds: number;
  worstSeconds: number;
  /** When its newest run in the window started. */
  lastRanAt?: string;
  /** The kind of stop, when its newest finished run failed. */
  lastStop?: RunStop;
};

export type RoutineReport = {
  /** When the first hour began. */
  since: string;
  /** When the report was made. */
  until: string;
  /** The scheduler's last pass. */
  sweptAt?: string;
  /** The Bots that have a routine, by name. */
  bots: Array<{ id: string; name: string }>;
  /** For each Bot every hour of the window, oldest first, the empty ones included. */
  hours: ReportHour[];
  routines: ReportRoutineRow[];
};

export const REPORT_DEFAULT_HOURS = 24;
/** A week: about as many rows as it is worth adding up in one answer. */
export const REPORT_MAX_HOURS = 168;

const HOUR_MS = 3_600_000;

/** When the first of `hours` whole-or-part hours ending now began. */
export function reportSince(now: Date, hours: number): Date {
  return new Date(
    Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - (hours - 1) * HOUR_MS,
  );
}

const noCounts = (): Counts => ({
  succeeded: 0,
  failed: 0,
  skipped: 0,
  stops: { timeLimit: 0, toolLimit: 0, silent: 0, other: 0 },
  tokens: 0,
});

export function routineReport(given: {
  routines: ReportRoutine[];
  /** The runs that started at or after `since`. Any earlier, or of a routine not given, are left out. */
  runs: ReportRun[];
  /** Names for the Bots. One with no name here goes by its id. */
  bots: Array<{ id: string; name: string }>;
  since: Date;
  now: Date;
  sweptAt?: Date | null;
}): RoutineReport {
  const first = given.since.getTime();
  const count = Math.max(
    1,
    Math.floor((given.now.getTime() - first) / HOUR_MS) + 1,
  );
  const routineOf = new Map(given.routines.map((each) => [each.id, each]));
  const nameOf = new Map(given.bots.map((each) => [each.id, each.name]));
  const agentIds = [...new Set(given.routines.map((each) => each.agentId))];

  const hours = new Map<string, ReportHour & { seen: Set<string> }>();
  for (const bot of agentIds)
    for (let i = 0; i < count; i++)
      hours.set(`${bot} ${i}`, {
        bot,
        hour: new Date(first + i * HOUR_MS).toISOString(),
        ran: 0,
        ...noCounts(),
        seen: new Set(),
      });

  const rows = new Map<
    string,
    ReportRoutineRow & { took: number[]; lastFinished: number }
  >();
  for (const routine of given.routines)
    rows.set(routine.id, {
      id: routine.id,
      title: routine.title ?? "",
      bot: routine.agentId,
      enabled: routine.enabled,
      limitSeconds: routine.maxMinutes
        ? routine.maxMinutes * 60
        : TURN_LIMITS.turnTimeoutMs / 1000,
      medianSeconds: 0,
      worstSeconds: 0,
      ...noCounts(),
      took: [],
      lastFinished: 0,
    });

  for (const run of given.runs) {
    const routine = routineOf.get(run.routineId);
    const row = rows.get(run.routineId);
    const started = run.startedAt.getTime();
    const index = Math.floor((started - first) / HOUR_MS);
    const hour = routine && hours.get(`${routine.agentId} ${index}`);
    if (!routine || !row || !hour) continue;

    if (!hour.seen.has(routine.id)) {
      hour.seen.add(routine.id);
      hour.ran++;
    }
    if (!row.lastRanAt || started > Date.parse(row.lastRanAt))
      row.lastRanAt = run.startedAt.toISOString();

    const tokens = run.usage
      ? run.usage.inputTokens + run.usage.outputTokens
      : 0;
    hour.tokens += tokens;
    row.tokens += tokens;

    // One still in flight, or stopped to wait for an answer, has not ended any way yet.
    if (
      run.status !== "succeeded" &&
      run.status !== "failed" &&
      run.status !== "skipped"
    )
      continue;
    hour[run.status]++;
    row[run.status]++;

    const seconds = run.finishedAt
      ? Math.max(0, (run.finishedAt.getTime() - started) / 1000)
      : null;
    // A skipped run was cut off by a restart: how long it had been going says nothing about the work.
    if (seconds !== null && run.status !== "skipped") row.took.push(seconds);

    const stop =
      run.status === "failed"
        ? stopOf(run.error, seconds, row.limitSeconds)
        : undefined;
    if (stop) {
      hour.stops[stop]++;
      row.stops[stop]++;
    }
    const finished = run.finishedAt?.getTime() ?? started;
    if (finished >= row.lastFinished) {
      row.lastFinished = finished;
      if (stop) row.lastStop = stop;
      else delete row.lastStop;
    }
  }

  return {
    since: given.since.toISOString(),
    until: given.now.toISOString(),
    ...(given.sweptAt ? { sweptAt: given.sweptAt.toISOString() } : {}),
    bots: agentIds
      .map((id) => ({ id, name: nameOf.get(id) ?? id }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    hours: [...hours.values()].map(({ seen: _seen, ...hour }) => hour),
    routines: [...rows.values()].map(
      ({ took, lastFinished: _lastFinished, ...row }) => {
        took.sort((a, b) => a - b);
        return {
          ...row,
          medianSeconds: Math.round(took[Math.floor(took.length / 2)] ?? 0),
          worstSeconds: Math.round(took[took.length - 1] ?? 0),
        };
      },
    ),
  };
}
