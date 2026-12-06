/**
 * Check what we compute a window of model calls costs against what the provider billed for it.
 *
 *   DATABASE_URL=... bun scripts/cost-check.ts <from> <to> [--model=deepseek-v4.1-flash]
 *       [--zen-cost=0.31] [--zen-input=18499788] [--zen-cached=17566592] [--zen-output=324042]
 *
 * Read-only. `<from>` and `<to>` are ISO times (2026-12-06T00:00:00Z). Without the --zen flags it prints
 * our totals for the window, to read against the provider's usage page by eye. With them it compares and
 * says what the difference points at.
 *
 * Every dollar figure we show (the pilot page, routine-cost.ts) is worked out from recorded tokens at the
 * rates below. Nothing has checked those against a bill, so this is how they get checked.
 *
 * The three ways a difference shows up:
 *   - Tokens match and dollars do not: a rate is wrong, or cached input is billed another way.
 *   - Tokens differ: a call went unrecorded, or the provider counts cached or reasoning tokens differently.
 *   - Both match: the figures can be trusted for this window.
 */
import postgres from "postgres";

/**
 * USD per million tokens: opencode Zen, DeepSeek V4.1 Flash. Confirmed on 2026-12-06 against the `cost` field
 * Zen's own models endpoint returns for `deepseek-v4.1-flash` ($0.12 input, $0.0024 cache read, $0.48 output),
 * so a difference found here is not the rates. The tokens Zen counts are what is still unchecked.
 */
const RATES = { input: 0.12, cached: 0.0024, output: 0.48 };

/** Cached tokens are part of input, so only the rest pays the input rate. */
export function dollars(t: { input: number; cached: number; output: number }): number {
  return ((t.input - t.cached) * RATES.input + t.cached * RATES.cached + t.output * RATES.output) / 1e6;
}

/** What the difference points at, from how far apart the tokens and the dollars are. */
export function diagnose(ours: { input: number; cached: number; output: number; cost: number }, zen: Partial<{ input: number; cached: number; output: number; cost: number }>): string[] {
  const off = (a: number, b: number | undefined) => (b === undefined || a === 0 ? null : (b - a) / a);
  const notes: string[] = [];
  const di = off(ours.input, zen.input);
  const dc = off(ours.cached, zen.cached);
  const dout = off(ours.output, zen.output);
  const dcost = off(ours.cost, zen.cost);
  const close = (d: number | null) => d !== null && Math.abs(d) <= 0.02;
  const tokensKnown = [di, dc, dout].some((d) => d !== null);
  const tokensMatch = [di, dc, dout].every((d) => d === null || close(d));
  if (!tokensKnown && dcost === null) return ["Nothing from the provider to compare. Pass --zen-cost and the token counts."];
  if (tokensKnown && !tokensMatch) {
    notes.push("Tokens differ by more than 2%. Calls may have gone unrecorded, or the provider counts cached or reasoning tokens another way.");
    if (di !== null && !close(di) && dout !== null && close(dout)) notes.push("Output matches and input does not: look at how cached input is counted, or at calls made outside the routines.");
  }
  if (dcost !== null) {
    if (close(dcost)) notes.push(tokensMatch ? "Dollars and tokens match within 2%. The figures can be trusted for this window." : "Dollars match within 2% even though tokens differ.");
    else if (tokensKnown && tokensMatch) notes.push(`Tokens match and dollars are ${dcost > 0 ? "higher" : "lower"} by ${Math.abs(dcost * 100).toFixed(0)}%. A rate is wrong, or cached input is billed at a different price.`);
    else notes.push(`Dollars are ${dcost > 0 ? "higher" : "lower"} by ${Math.abs(dcost * 100).toFixed(0)}%.`);
  }
  return notes;
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("Set DATABASE_URL.");
    process.exit(1);
  }
  const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const flag = (name: string) =>
    process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const from = positional[0];
  const to = positional[1];
  if (!from || !to || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    console.error("Usage: cost-check.ts <from ISO> <to ISO> [--model=...] [--zen-cost=...] [--zen-input=...] [--zen-cached=...] [--zen-output=...]");
    process.exit(1);
  }
  const model = flag("model") ?? "deepseek-v4.1-flash";
  const sql = postgres(url, { max: 1, connect_timeout: 15 });
  try {
    const [row] = await sql<{ calls: number; input: string; cached: string; output: string; reasoning: string; first: Date | null; last: Date | null }[]>`
      select count(*)::int calls, coalesce(sum(input_tokens), 0) input, coalesce(sum(cache_read_tokens), 0) cached,
             coalesce(sum(output_tokens), 0) output, coalesce(sum(reasoning_tokens), 0) reasoning,
             min(created_at) first, max(created_at) last
      from model_calls
      where model = ${model} and created_at >= ${new Date(from)} and created_at < ${new Date(to)}`;
    const ours = { input: Number(row!.input), cached: Number(row!.cached), output: Number(row!.output) };
    const cost = dollars(ours);
    console.log(`${model}, ${from} to ${to}`);
    console.log(`  ${row!.calls} calls (${row!.first?.toISOString() ?? "none"} to ${row!.last?.toISOString() ?? "none"})`);
    console.log(`  input ${ours.input.toLocaleString()} (of which cached ${ours.cached.toLocaleString()}), output ${ours.output.toLocaleString()} (reasoning ${Number(row!.reasoning).toLocaleString()} of it)`);
    console.log(`  computed cost $${cost.toFixed(4)} at $${RATES.input} in, $${RATES.cached} cached, $${RATES.output} out per 1M`);
    console.log(`  if the provider bills uncached input separately from cached, our input would read ${(ours.input - ours.cached).toLocaleString()} uncached`);

    const num = (name: string) => (flag(name) === undefined ? undefined : Number(flag(name)));
    const zen = { cost: num("zen-cost"), input: num("zen-input"), cached: num("zen-cached"), output: num("zen-output") };
    if (Object.values(zen).some((v) => v !== undefined)) {
      console.log("\nAgainst the provider:");
      const line = (label: string, a: number, b: number | undefined, money = false) =>
        b === undefined ? undefined : console.log(`  ${label.padEnd(8)} ours ${money ? "$" + a.toFixed(4) : a.toLocaleString()}  theirs ${money ? "$" + b.toFixed(4) : b.toLocaleString()}  (${a === 0 ? "n/a" : (((b - a) / a) * 100).toFixed(1) + "%"})`);
      line("input", ours.input, zen.input);
      line("cached", ours.cached, zen.cached);
      line("output", ours.output, zen.output);
      line("cost", cost, zen.cost, true);
      for (const note of diagnose({ ...ours, cost }, zen)) console.log(`  -> ${note}`);
    } else {
      console.log("\nRead the same window off the provider's usage page, then run again with --zen-cost, --zen-input, --zen-cached and --zen-output.");
    }
  } finally {
    await sql.end();
  }
}
