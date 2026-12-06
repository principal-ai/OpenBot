/**
 * What each routine run cost, and for a run that published a trail, how big the pull request was.
 *
 *   DATABASE_URL=... bun scripts/routine-cost.ts [hours=24] [title filter] [--json=path]
 *
 * With --json, the runs are also written as tokens (not dollars) for dev-feed's pilot page fixture.
 *
 * Read-only. The tokens come from `routine_runs.usage`, which the run's close writes. Dollars are
 * worked out here, at the rates below, because a price changes and the tokens do not.
 *
 * A run is tied to its pull request by the trail it published: dev-feed lists every trail with its
 * pull request number and when it was written, so a trail written inside the run's window, for the
 * routine's repository, is that run's. The size comes from GitHub, where it never changes.
 * Needs `gh` signed in.
 */
import postgres from "postgres";

/** USD per million tokens. opencode Zen, DeepSeek V4.1 Flash, as listed 2026-12-06 (60% off list). */
const RATES = { input: 0.12, cached: 0.0024, output: 0.48 };
const FEED = process.env.DEV_FEED_URL ?? "https://dev-feed.dev-feed.workers.dev";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL.");
  process.exit(1);
}
const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const hours = Number(positional[0] ?? 24) || 24;
const filter = positional[1] ?? "";
const jsonPath = process.argv
  .find((a) => a.startsWith("--json="))
  ?.slice("--json=".length);
const captured: Record<string, unknown>[] = [];

type Usage = {
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
};

/** Cached tokens are part of input, so only the rest is charged at the input rate. */
export function dollars(usage: Usage): number {
  return (
    ((usage.inputTokens - usage.cachedTokens) * RATES.input +
      usage.cachedTokens * RATES.cached +
      usage.outputTokens * RATES.output) /
    1e6
  );
}

type Trail = { org: string; repo: string; pr?: number; createdAt: string };
type Size = { files: number; lines: number };

const sizes = new Map<string, Size | null>();
async function sizeOf(repo: string, pr: number): Promise<Size | null> {
  const key = `${repo}#${pr}`;
  if (sizes.has(key)) return sizes.get(key) ?? null;
  const proc = Bun.spawn(["gh", "api", `repos/${repo}/pulls/${pr}`], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const text = await new Response(proc.stdout).text();
  let size: Size | null = null;
  try {
    const pull = JSON.parse(text);
    size = {
      files: pull.changed_files,
      lines: pull.additions + pull.deletions,
    };
  } catch {}
  sizes.set(key, size);
  return size;
}

const sql = postgres(url, { max: 1, connect_timeout: 15 });
try {
  const feed = (await (await fetch(`${FEED}/api/trails`)).json()) as {
    trails: Trail[];
  };
  const runs = await sql<
    {
      title: string;
      instruction: string;
      started_at: Date;
      finished_at: Date;
      status: string;
      usage: Usage | null;
    }[]
  >`
    select ro.title, ro.instruction, r.started_at, r.finished_at, r.status, r.usage
    from routine_runs r join routines ro on ro.id = r.routine_id
    where r.finished_at is not null and r.usage is not null
      and r.started_at > now() - make_interval(hours => ${hours})
      and ro.title like ${`%${filter}%`}
    order by r.started_at`;

  let total = 0;
  const byTitle = new Map<string, { cost: number; runs: number }>();
  for (const run of runs) {
    const usage = run.usage as Usage;
    const cost = dollars(usage);
    total += cost;
    const was = byTitle.get(run.title) ?? { cost: 0, runs: 0 };
    byTitle.set(run.title, { cost: was.cost + cost, runs: was.runs + 1 });

    // The trail this run published, if any, and how big its pull request was.
    const wrote = feed.trails.find(
      (trail) =>
        trail.pr !== undefined &&
        new Date(trail.createdAt) >= run.started_at &&
        new Date(trail.createdAt) <= run.finished_at &&
        run.instruction.toLowerCase().includes(`${trail.org}/${trail.repo}`.toLowerCase()),
    );
    const size = wrote?.pr
      ? await sizeOf(`${wrote.org}/${wrote.repo}`, wrote.pr)
      : null;
    captured.push({
      startedAt: run.started_at.toISOString(),
      finishedAt: run.finished_at.toISOString(),
      routine: run.title,
      status: run.status,
      calls: usage.calls,
      input: usage.inputTokens,
      cached: usage.cachedTokens,
      output: usage.outputTokens,
      ...(wrote?.pr
        ? {
            repo: `${wrote.org}/${wrote.repo}`,
            pr: wrote.pr,
            ...(size ? { files: size.files, lines: size.lines } : {}),
          }
        : {}),
    });
    console.log(
      `${run.started_at.toISOString().slice(5, 16)}Z  ${run.title.padEnd(32)} ${run.status.padEnd(9)} ${String(usage.calls).padStart(3)} calls  $${cost.toFixed(4)}` +
        (wrote?.pr
          ? `  ${wrote.org}/${wrote.repo}#${wrote.pr}${size ? `  ${size.files} files, ${size.lines} lines` : ""}`
          : ""),
    );
  }
  console.log(`\n${runs.length} runs in ${hours}h, $${total.toFixed(2)}`);
  for (const [title, v] of [...byTitle].sort((a, b) => b[1].cost - a[1].cost))
    console.log(
      `  $${v.cost.toFixed(3)}  ${title}  (${v.runs} runs, $${(v.cost / v.runs).toFixed(4)} each)`,
    );
  if (jsonPath) {
    await Bun.write(
      jsonPath,
      JSON.stringify({ capturedAt: new Date().toISOString(), runs: captured }),
    );
    console.log(`wrote ${captured.length} runs to ${jsonPath}`);
  }
} finally {
  await sql.end();
}
