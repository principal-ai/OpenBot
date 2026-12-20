import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import {
  REPORT_DEFAULT_HOURS,
  REPORT_MAX_HOURS,
  type ReportRoutine,
  type ReportRun,
  reportSince,
  routineReport,
} from "./routine-report";
import type { BotDetail, BotModels } from "./routes";

/**
 * One key that reads what Bots are told and may use, and does nothing else.
 *
 * WHY. Another site of ours shows, beside its checks of a Bot, the instructions and tools the Bot
 * has. A person's token can read those, but it is a person: it reaches only the Bots that person
 * can talk to, ends on its expiry date or with their account, and to read a Bot in full it must be
 * one that may propose, which is far more than a page that only shows text should hold.
 *
 * WHAT IT IS. A key the deployment names, with the Bots it may read. It belongs to nobody, so it
 * has no conversations, no Bots of its own and nothing to act as. It is read on the routes below
 * and nowhere else: it is not an API token (`obt_`), the token guard refuses it, and it
 * cannot chat, propose, change a Bot or learn of a Bot it was not given. The list is those same
 * Bots by name with the model each runs on, for a page that shows them side by side.
 *
 * ROUTINES. The same key reads how those Bots' routines ran, added up (routine-report.ts): counts,
 * durations and tokens by Bot and hour and by routine. Figures and a routine's title, never a run's
 * error, an instruction, an owner or a conversation.
 *
 * WHICH BOTS. The ones the deployment lists by id, or every Bot when it lists `*`. Whoever sets
 * the deployment's settings already reads every Bot's instructions, so naming a Bot here is theirs
 * to decide and no owner's publishing is asked for. A Bot's instructions can say a good deal about
 * how a team works: list `*` only for a reader that should see them all.
 *
 * IT IS CONFIGURATION AND NOTHING ELSE, like the machine account (machine-account.ts): a changed
 * key replaces the one before and removing the settings ends it, when the server restarts. Nothing
 * is kept in the database.
 */

/** Its own prefix, so it is never taken for a person's token and a person's token never for it. */
export const BOT_READER_PREFIX = "obr_";
const KEY = /^obr_[A-Za-z0-9_-]{43}$/;
/** In place of ids: every Bot, the ones made later included. It stands alone. */
export const EVERY_BOT = "*";
export const BOT_READER_MAX_BOTS = 50;

export type BotReader = {
  key: string;
  /** The Bots the key reads, or `[EVERY_BOT]`. */
  agentIds: string[];
};

/** The reader from the deployment's settings, or null where none is set up. */
export function botReaderFrom(
  environment: Record<string, string | undefined>,
): BotReader | null {
  const key = environment.BOT_READER_KEY?.trim() ?? "";
  const agentIds = [
    ...new Set(
      (environment.BOT_READER_AGENT_IDS ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  if (!key && agentIds.length === 0) return null;
  // Half a setup is a mistake. The server logs this and leaves the reader off; it does not stop.
  if (!key || agentIds.length === 0)
    throw new Error(
      "BOT_READER_KEY and BOT_READER_AGENT_IDS must be set together, or neither.",
    );
  if (!KEY.test(key))
    throw new Error(
      "BOT_READER_KEY must be obr_ followed by 43 characters: echo \"obr_$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')\"",
    );
  if (agentIds.includes(EVERY_BOT) && agentIds.length > 1)
    throw new Error(
      "BOT_READER_AGENT_IDS is * for every Bot, or a list of Bots, not both.",
    );
  if (agentIds.length > BOT_READER_MAX_BOTS)
    throw new Error(
      `BOT_READER_AGENT_IDS names more than ${BOT_READER_MAX_BOTS} Bots. Use * for every Bot.`,
    );
  return { key, agentIds };
}

/** Whether the reader may read this Bot. */
export const botReaderReads = (reader: BotReader, agentId: string) =>
  reader.agentIds.includes(EVERY_BOT) || reader.agentIds.includes(agentId);

const digest = (text: string) => createHash("sha256").update(text).digest();
/** Compared as digests, so neither the time taken nor the length says how near a guess was. */
const sameKey = (offered: string, key: string) =>
  timingSafeEqual(digest(offered), digest(key));

/** A Bot as the list gives it: `model` as {@link BotDetail} says it, absent for one that runs elsewhere. */
export type ListedBot = {
  id: string;
  name: string;
  title: string;
  model?: string | null;
};

/**
 * `GET /bots`, `GET /bots/:id` and `GET /routine-runs`, and nothing else. Every refusal for a wrong or missing key is
 * the same 401, so a caller without the key learns nothing about which Bots exist.
 */
export function createBotReaderRoutes(deps: {
  reader: BotReader;
  /** One Bot in full whoever owns it, or null when there is none. Never what its model may be set to. */
  detail(agentId: string): Promise<BotDetail | null>;
  /** Every Bot there is, whoever owns it. Only the ones the reader reads are sent. */
  list(): Promise<ListedBot[]>;
  /** The deployment's default model and the names of the ones offered, which a null model means. */
  models(): Promise<BotModels>;
  /**
   * Every routine there is, whoever owns it, with the runs that started at or after `since` and the
   * scheduler's last pass. Only the routines of Bots the reader reads are added up. Absent where
   * the deployment runs no routines: the route then answers 404.
   */
  routineRuns?(since: Date): Promise<{
    routines: ReportRoutine[];
    runs: ReportRun[];
    sweptAt?: Date | null;
  }>;
  /** The time, for a test to hold still. */
  now?(): Date;
}) {
  const routes = new Hono();
  const refused = (authorization: string | undefined) => {
    const offered = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1];
    return !offered || !sameKey(offered, deps.reader.key);
  };
  // The same shape the token's list has (`/api/delivery/bots`), so one reader reads either.
  routes.get("/bots", async (c) => {
    if (refused(c.req.header("authorization")))
      return c.json({ error: "This key is not accepted." }, 401);
    const bots = (await deps.list())
      .filter((bot) => botReaderReads(deps.reader, bot.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    return c.json({ models: await deps.models(), bots }, 200, {
      "cache-control": "no-store",
    });
  });
  routes.get("/bots/:id", async (c) => {
    if (refused(c.req.header("authorization")))
      return c.json({ error: "This key is not accepted." }, 401);
    const agentId = c.req.param("id");
    if (!botReaderReads(deps.reader, agentId))
      return c.json({ error: "This key does not read that Bot." }, 403);
    const found = await deps.detail(agentId);
    if (!found) return c.json({ error: "No such Bot." }, 404);
    // Read only: what the model may be set to is for a token that can ask to set it.
    const { models: _models, ...bot } = found;
    return c.json({ bot }, 200, { "cache-control": "no-store" });
  });
  // `?hours=`: how far back, a day when not said and a week at most.
  routes.get("/routine-runs", async (c) => {
    if (refused(c.req.header("authorization")))
      return c.json({ error: "This key is not accepted." }, 401);
    if (!deps.routineRuns)
      return c.json({ error: "This deployment runs no routines." }, 404);
    const asked = c.req.query("hours");
    const hours = asked === undefined ? REPORT_DEFAULT_HOURS : Number(asked);
    if (!Number.isInteger(hours) || hours < 1 || hours > REPORT_MAX_HOURS)
      return c.json(
        { error: `hours is a whole number from 1 to ${REPORT_MAX_HOURS}.` },
        400,
      );
    const now = deps.now?.() ?? new Date();
    const since = reportSince(now, hours);
    const [read, bots] = await Promise.all([
      deps.routineRuns(since),
      deps.list(),
    ]);
    const routines = read.routines.filter((routine) =>
      botReaderReads(deps.reader, routine.agentId),
    );
    return c.json(
      routineReport({
        routines,
        runs: read.runs,
        bots,
        since,
        now,
        sweptAt: read.sweptAt,
      }),
      200,
      { "cache-control": "no-store" },
    );
  });
  return routes;
}
