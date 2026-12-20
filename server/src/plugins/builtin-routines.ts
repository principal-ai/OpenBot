import { runTimeZone } from "@principal-ai/shared/person-time-zone";
import { currentApprovalContext } from "@principal-ai/toolkit/continuation";
import { cutAtCodeUnits } from "../channels/text";
import { appsPage } from "../edition";
import {
  callGoalTool,
  GOAL_TOOLS,
  isGoalTool,
} from "../responsibilities/chat-tools";
import {
  callTriggerTool,
  isTriggerTool,
  TRIGGER_TOOLS,
} from "../responsibilities/trigger-tools";
import {
  ResponsibilityNotFoundError,
  ResponsibilityRefusedError,
} from "../responsibilities/types";
import { ROUTINE_MAX_MINUTES } from "../routines/limits";
import {
  MAX_RUN_ERROR,
  type Routine,
  RoutineNotFoundError,
  type RoutinePatch,
  RoutineRefusedError,
  type RoutineStore,
  type RoutineSummary,
} from "../routines/store";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";

/**
 * The builtin transport for Routines: a Bot keeping, changing and dropping a person's standing
 * instructions, without leaving the building.
 *
 * WHAT MAKES THIS DIFFERENT FROM EVERY OTHER TRANSPORT. There is no vendor. `mcp` dials somebody
 * else's server and `google-drive-rest` dials Google; both answer to a credential, and who holds it
 * is settled before the connection is built. Here there is no credential at all — the call runs
 * against this deployment's own tables — so the ACTOR is not context, it is the authorization. That
 * is why {@link callTool} refuses a run that is not attributed to a person, and why the owner and
 * the Bot are read off the connection and never out of the arguments.
 *
 * It implements the same interface as the other two, as module-level exports, because that is the
 * shape {@link ./transport} resolves: a `TransportKind` maps to a MODULE. Which is also why the store
 * arrives through {@link useRoutineTools} rather than through a constructor — see the comment there.
 */

/**
 * What the tools act on.
 *
 * A narrow projection of `RoutineStore` — the five sweep methods and `setEnabled` are deliberately
 * absent, because nothing a model calls has any business advancing a clock or opening a run row. A
 * store satisfies this structurally, so wiring it is one call and no adapter.
 */
export type RoutineTools = Pick<
  RoutineStore,
  "create" | "listFor" | "update" | "remove"
>;

let installed: RoutineTools | null = null;

/**
 * Hand this module the store, once, from the place that builds stores.
 *
 * A module-level binding rather than a constructor argument, because `transportFor` resolves a kind
 * to a MODULE and there is no seam to pass anything through: the registry is built at import time,
 * long before `index.ts` has a database. Mutable and set once, so a test can install a recording
 * stub and the real boot can install the store, and neither has to know about the other.
 *
 * `null` is a supported argument, and not only for symmetry: the suite is one process, so a test
 * that installs a stub has to be able to take it back out again.
 */
export function useRoutineTools(tools: RoutineTools | null): void {
  installed = tools;
}

/** What a block refuses: `changes` leaves the list tools working, `everything` does not. */
export type RoutineBlock = "changes" | "everything" | null;

let blocked:
  | ((ownerUserId: string, agentId: string) => Promise<RoutineBlock>)
  | null = null;

/**
 * Names who may not set anything up here: no routine, goal or trigger, and no change to one. Every
 * goal and trigger tool a conversation has is served by this module, and every Bot holds this app,
 * so the refusal has to be where the call is made, and this is the only place.
 *
 * `changes` is for the review account (oauth/review.ts): it still reads what exists, which is its
 * own. `everything` is for a Bot that answers strangers through a token kept to its named Bots
 * (delivery/api-tokens.ts): what it is asked comes from whoever found the page, and what it would
 * read or set up belongs to the token's person, so it does neither. `null` takes the block off.
 */
export function useRoutineBlock(
  check:
    | ((ownerUserId: string, agentId: string) => Promise<RoutineBlock>)
    | null,
): void {
  blocked = check;
}

/**
 * The four tools, as the same shape a server would have answered `tools/list` with.
 *
 * THE DESCRIPTIONS ARE THE PRODUCT HERE. Every other field is mechanical; these are the only thing
 * standing between "remind me at nine" and a routine that fires at nine UTC for ever, or every
 * minute, or into somebody else's channel. A tool a model misuses is not a failed call — it is a
 * wrong schedule that keeps being wrong on a timer. So the cron contract is written out in full,
 * with worked examples, rather than left to a field named `cron`.
 *
 * HOW THE INSTRUCTION IS PHRASED IS PART OF THAT CONTRACT, and it was learned the hard way: a
 * routine stored as "Every run, append the current date and time to the Notion page …" fired, and the
 * turn read its own schedule-shaped text as a question about SCHEDULING — it checked that the routine
 * existed, said so, and appended nothing, successfully. `toolkit/run-turn.ts` now frames the firing
 * turn as a firing; this is the other half, so the sentence is written as work to begin with.
 */
const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "create_routine",
    description: [
      "Set up a routine: an instruction you carry out on a schedule for the person you are talking to.",
      "",
      "Write the `instruction` as the work of a single firing, in the imperative, and do not restate the schedule",
      'inside it: `Append the current UTC time to the page "Log"`, not `Every 15 minutes, append the current',
      'UTC time to the page "Log"`. The schedule belongs in `cron`, and the instruction is handed to a turn',
      "that has already fired on it — an instruction that describes a schedule reads as a request to set one",
      "up, and gets answered instead of carried out.",
      "",
      "The schedule is a five-field cron expression, in the order `minute hour day-of-month month day-of-week`.",
      "`0 9 * * 1-5` is weekdays at nine in the morning. `30 18 * * *` is every day at half past six in the",
      "evening. `0 9 1 * *` is the first of the month at nine. A routine may run at most every 15 minutes;",
      "anything more frequent is refused.",
      "",
      "Pass the person's IANA timezone (`America/New_York`, `Europe/Madrid`) whenever they speak in local",
      "time, and `UTC` when they mean UTC. Left out, it is the person's own time zone when their browser",
      "said it for this conversation and UTC otherwise, so a schedule set without one may fire at a UTC hour",
      "rather than at theirs.",
      "",
      "The routine posts its reply into a conversation. Leave `channelId` out and it posts into this",
      "conversation, the one you are being asked in. Pass a `channelId` only when the person asks for a",
      "different conversation. Where there is no conversation here and you share more than one with this",
      "person, you are given them by title and id: ask the person which one, offering each by its title,",
      "and pass the id they choose.",
      "",
      'When the person gives the routine a name ("call it Morning briefing", "a daily routine called Inbox',
      'sweep"), pass that name as `title`, in their words. The Routines page and your own page in Principal AI',
      "show the routine by it. Pass a title only when the person named the routine, and never make one up.",
      "Without one, a routine that runs one of your goals carries that goal's title, and any other is",
      "named by its instruction.",
      "",
      "To run one of your goals on a schedule, pass the goal's id, from `create_goal` or `list_goals`, as",
      '`goalId`, and write the `instruction` as running it (`Run the goal "Track Principal AI releases"`). The',
      "routine is then the goal's: the goal repeats, so none of its runs completes it, and the Bot's page lists",
      "the two together. Leave `title` out unless the person named the routine.",
      "",
      "It takes no owner and no Bot. The routine belongs to the person you are talking to and runs as you;",
      "both are taken from the run itself, and there is no field for either.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        instruction: {
          type: "string",
          description:
            'The work of one firing, imperative, with no schedule restated in it: `Append the current UTC time to the page "Log"`.',
        },
        title: {
          type: "string",
          description:
            "The name the person gave the routine, in their words, such as `Morning briefing`. At most 100 characters. Omit it unless they named it; never make one up. Omitted, a routine that runs one of your goals carries the goal's title.",
        },
        goalId: {
          type: "string",
          description:
            "The id of the goal this routine runs, from `create_goal` or `list_goals`. Pass it whenever the routine is there to run one of your goals.",
        },
        cron: {
          type: "string",
          description:
            "Five fields: `minute hour day-of-month month day-of-week`. At most every 15 minutes.",
        },
        timezone: {
          type: "string",
          description:
            "The person's IANA timezone, such as `Europe/Madrid`, or `UTC`. Omitted: the person's own time zone when known, UTC otherwise.",
        },
        channelId: {
          type: "string",
          description:
            "The id of the conversation the reply is posted into. Omit it to post into this conversation.",
        },
        freshContext: {
          type: "boolean",
          description:
            "True starts every firing from nothing, without the conversation so far; the reply is still posted into the conversation. Use it when the instruction holds everything the work needs.",
        },
        maxMinutes: {
          type: "integer",
          minimum: 1,
          maximum: 30,
          description:
            "How many minutes one firing may take before it is stopped. Omit it for the default of 5. Raise it for work that is long on purpose.",
        },
        maxToolCalls: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description:
            "How many rounds of tool calls one firing may take before it is cut off as runaway. Omit it for the default of 30. Raise it for work that is long on purpose.",
        },
      },
      required: ["instruction", "cron"],
    },
  },
  {
    name: "list_routines",
    description: [
      "List the routines you run for this person: each one's title when it has one, its schedule in",
      "words, its timezone, the channel it posts into, when it next runs, how the last run went, and its id.",
      "",
      "Take the id from here before changing or deleting one. The id is for your routine tools only: never",
      "show it to the person, who knows a routine by its title or its instruction. It lists only the",
      "routines that run as you. A routine another Bot runs for this person is not listed, and you can't",
      "change or delete it: the result says how many there are, and the person sees them all on the",
      "Routines page.",
    ].join("\n"),
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "update_routine",
    description: [
      "Change one of the routines you run for this person: its title, its instruction, its schedule, its timezone, the",
      "channel it posts into, or whether it is switched on.",
      "",
      "Give the id from `list_routines` and only the fields that change; anything left out stays as it is. A",
      "new `cron` follows exactly the same five-field rules as `create_routine`, and a routine switched back",
      "on is scheduled from now rather than from wherever it left off.",
      "",
      "A new `instruction` follows the same rule as `create_routine`'s: the work of one firing, imperative, and",
      'do not restate the schedule inside it — `Append the current UTC time to the page "Log"`, not `Every 15',
      'minutes, append the current UTC time to the page "Log"`.',
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The routine's id, from `list_routines`.",
        },
        title: {
          type: "string",
          description:
            "A new name for the routine, in the person's words, such as `Morning briefing`. At most 100 characters.",
        },
        instruction: {
          type: "string",
          description:
            "A new instruction, replacing the old one entirely. The work of one firing, imperative, with no schedule restated in it.",
        },
        cron: {
          type: "string",
          description:
            "A new schedule. Five fields: `minute hour day-of-month month day-of-week`. At most every 15 minutes.",
        },
        timezone: {
          type: "string",
          description: "A new IANA timezone, such as `America/New_York`.",
        },
        goalId: {
          type: "string",
          description:
            "The id of the goal this routine runs from now on, from `list_goals`.",
        },
        channelId: {
          type: "string",
          description:
            "The id of a different conversation to post into. Must be one you and this person share.",
        },
        enabled: {
          type: "boolean",
          description:
            "False switches it off without deleting it; true switches it back on.",
        },
        freshContext: {
          type: "boolean",
          description:
            "True starts every firing from nothing, without the conversation so far; false continues the conversation.",
        },
        maxMinutes: {
          type: ["integer", "null"],
          minimum: 1,
          maximum: 30,
          description:
            "How many minutes one firing may take before it is stopped. Null puts it back to the default of 5.",
        },
        maxToolCalls: {
          type: ["integer", "null"],
          minimum: 1,
          maximum: 200,
          description:
            "How many rounds of tool calls one firing may take before it is cut off as runaway. Null puts it back to the default of 30.",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "delete_routine",
    description: [
      "Delete one of the routines you run for this person, by the id from `list_routines`. It stops for good and there is",
      "nothing to undo. When they might want it back, switch it off with `update_routine` instead.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The routine's id, from `list_routines`.",
        },
      },
      required: ["id"],
    },
  },
]);

/**
 * Who this call is for, which Bot is making it, and which conversation it was asked in.
 *
 * `url` and `token` are the shared connection shape and are both unused here: there is no host to
 * dial and no credential to send. The ones that matter are the ones a model never supplies.
 */
type Connection = {
  url: string;
  token?: string;
  actorId?: string;
  botId?: string;
  /**
   * The run's own thread, which is where "post it here" points. A hint the store checks against
   * the owner's own conversations, never a channel by itself; see `RoutineInput.threadId`.
   */
  threadId?: string;
};

/**
 * The list is static, actor-free and needs no store.
 *
 * The four definitions are schemas in this file: nothing to discover, nobody to ask, no credential to
 * hold. It takes no argument at all, which is honest about that — and load-bearing, because the only
 * call site is `refreshTools`, which passes `{url, token}` and never an actor. A list that insisted
 * on one would store zero tools and Routines would advertise nothing to anybody. The refusal that
 * belongs to the actor is {@link callTool}'s, where the actor is what authorizes the change.
 */
export async function listTools(): Promise<McpTool[]> {
  // The trigger and goal tools ride this transport so the same catalogue grant governs them.
  return [...TOOLS, ...TRIGGER_TOOLS, ...GOAL_TOOLS].map((tool) => ({
    ...tool,
  }));
}

export const listNeedsCredential = false;

/** This list is this file, so every start brings the saved copy up to date with it. */
export const listIsThisCode = true;

const failure = (message: string): McpCallResult => ({
  text: message,
  isError: true,
  truncated: false,
});

/** Success as a result, with the same visible cap the vendor transports use. */
function asResult(text: string): McpCallResult {
  if (text.length <= MAX_RESULT_CHARS) {
    return { text, isError: false, truncated: false };
  }
  return {
    text: `${cutAtCodeUnits(text, MAX_RESULT_CHARS)}\n\n[truncated: the tool returned ${text.length} characters]`,
    isError: false,
    truncated: true,
  };
}

/** A string argument that was actually given, or nothing. Blank is not a value. */
function stringArg(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The most tool rounds a routine may be given. The default is the turn engine's own. */
const MAX_TOOL_CALLS_LIMIT = 200;

const toolCallLimit = (value: unknown): number | undefined =>
  Number.isInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= MAX_TOOL_CALLS_LIMIT
    ? (value as number)
    : undefined;

/** The most minutes a routine may be given. The default is the turn engine's own five. */
const MAX_MINUTES_LIMIT = ROUTINE_MAX_MINUTES;

const minutesLimit = (value: unknown): number | undefined =>
  Number.isInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= MAX_MINUTES_LIMIT
    ? (value as number)
    : undefined;

const BAD_MINUTES = `maxMinutes is a whole number from 1 to ${MAX_MINUTES_LIMIT}.`;

const BAD_TOOL_CALLS = `maxToolCalls is a whole number from 1 to ${MAX_TOOL_CALLS_LIMIT}.`;

/**
 * The target conversation as the person would recognise it: by the title the sidebar shows, since
 * its name is only its Bots' names and every conversation with this Bot shares it. A broken one is
 * named as broken.
 */
function channelOf(summary: RoutineSummary): string {
  const title = summary.channelTitle
    ? `"${summary.channelTitle}"`
    : summary.channelName;
  if (summary.channelDeleted) {
    return `${title ?? "a conversation"} (which no longer exists, so it cannot post)`;
  }
  return title ?? summary.channelId;
}

/** The last firing, in the plainest true words. Null status with a null finish means in flight. */
function lastRunOf(summary: RoutineSummary): string {
  const run = summary.lastRun;
  if (!run) return "never run";
  if (!run.finishedAt) return "running now";
  return `last ran ${run.finishedAt.toISOString()}${run.status ? ` (${run.status})` : ""}`;
}

/** The moment a result is written, and the person's own time zone when the run asking says it. */
type Clock = { now: Date; timeZone: string | undefined };

/** Now, and the time zone the person's browser said for the run making this call (`person-time-zone.ts`). */
function clockOfRun(): Clock {
  return {
    now: new Date(),
    timeZone: runTimeZone(currentApprovalContext()?.forwardedProps),
  };
}

/**
 * `at` on the person's clock: "Saturday, November 7, 2026 at 9:00 AM UTC", or "... at 9:00 AM PST
 * (America/Los_Angeles)" for a zone whose short name is not its name, which is every zone but UTC.
 *
 * Built from parts, because the engine's own formatting joins the time and "AM" with a narrow
 * no-break space on newer ICU versions, and the wording would then change under the model with the
 * runtime. The ISO instant when Intl cannot say.
 */
function onClock(at: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZoneName: "short",
    }).formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((entry) => entry.type === type)?.value ?? "";
    const zone = part("timeZoneName");
    return `${part("weekday")}, ${part("month")} ${part("day")}, ${part("year")} at ${part("hour")}:${part("minute")} ${part("dayPeriod")} ${zone === timeZone ? zone : `${zone} (${timeZone})`}`;
  } catch {
    return at.toISOString();
  }
}

const plural = (count: number, unit: string) =>
  `${count} ${unit}${count === 1 ? "" : "s"}`;

/** How far `at` is from `now`, in the two largest units: "6 minutes", "1 hour and 6 minutes". */
function fromNow(at: Date, now: Date): string {
  const minutes = Math.round((at.getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "due now";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const [larger, smaller] =
    days > 0
      ? [plural(days, "day"), hours > 0 ? plural(hours, "hour") : null]
      : hours > 0
        ? [plural(hours, "hour"), rest > 0 ? plural(rest, "minute") : null]
        : [plural(rest, "minute"), null];
  return `${smaller ? `${larger} and ${smaller}` : larger} from now`;
}

/**
 * When it next fires, on the person's clock, and how long that is from now.
 *
 * A Bot is told only today's date (`todayGuidance`), never the time. Given "next
 * 2026-11-07T09:00:00.000Z" at 08:54 UTC, a Bot told the person the first run was tomorrow, "since
 * it's already past that time", six minutes before it ran. So the answer says the time in the
 * person's own zone (the routine's when the run does not carry one) and how far away it is, and
 * leaves the Bot nothing to work out.
 */
function nextRunOf(summary: RoutineSummary, clock: Clock): string {
  const at = summary.nextRunAt;
  return `next run ${onClock(at, clock.timeZone ?? summary.timezone)}, ${fromNow(at, clock.now)}`;
}

/**
 * How a result labels a routine's id: for the tools that take it, and never for the person, who
 * knows a routine by its title or its instruction.
 */
const ID_LABEL = "id for your routine tools only, never shown to the person";

/**
 * One routine in words.
 *
 * `schedule` is OPAQUE DISPLAY TEXT from the store — prose for the shapes it can render, the raw
 * expression otherwise. Shown verbatim either way, never parsed and never used to work out a time:
 * `nextRunAt` is the authoritative firing, and it comes from the store too. The whole point of
 * answering in words is that the model confirms a schedule in language a person can check, rather
 * than reading five fields back to somebody who did not write them.
 */
function inWords(summary: RoutineSummary, clock: Clock): string {
  const parts = [
    `${summary.schedule} (${summary.timezone})`,
    `in ${channelOf(summary)}`,
    // The store does not recompute `nextRunAt` on disable, so a switched-off routine's stored
    // value is a stale firing time, not a fact — stating it as "next" would let a model repeat a
    // time that will never come until somebody switches it back on.
    summary.enabled ? nextRunOf(summary, clock) : "next when switched back on",
    lastRunOf(summary),
    // The model needs this to change or delete the routine later, and it cannot derive it. A Bot
    // given a bare "id: routine_…" read it out to the person, so the label says who it is for.
    `${ID_LABEL}: ${summary.id}`,
  ];
  if (!summary.enabled) parts.push("switched off");
  const named = summary.title
    ? `"${summary.title}", instruction "${summary.instruction}"`
    : `"${summary.instruction}"`;
  return `${named} — ${parts.join(" · ")}`;
}

/**
 * What a Bot is told about the routines it is not shown: how many, and where the person sees them.
 *
 * FOUND IN THE TRAILS PILOT: Ask about trails, asked what "openbot" was working on, listed routines
 * and was given all 23 of the person's, every one of them the Trail Builder's, with nothing saying
 * whose they were. It reported them as its own work. A goal and a trigger were always one Bot's
 * (`responsibilities/tools.ts`, `trigger-tools.ts`); a routine was the person's, whichever Bot asked.
 * So a Bot is now given the routines that run as it and only a count of the rest, which is enough to
 * say "there are others" and too little to describe them as its own.
 */
function othersRun(count: number): string[] {
  if (count === 0) return [];
  const others =
    count === 1
      ? "This person has 1 other routine, which another Bot runs."
      : `This person has ${count} other routines, which other Bots run.`;
  return [
    `${others} They are not yours to list, change or delete: the person sees them on the Routines page.`,
  ];
}

/**
 * Refuse a routine that runs as another Bot, before it is changed or deleted.
 *
 * The store guards by owner alone, because the Routines page acts for the person on every Bot's
 * routines. Which Bot a routine runs as never changes, so reading it first is not a race: a routine
 * deleted in between is the store's not-found, the same sentence.
 */
async function ownRoutine(
  tools: RoutineTools,
  ownerUserId: string,
  agentId: string,
  id: string,
): Promise<void> {
  const found = (await tools.listFor(ownerUserId)).find((one) => one.id === id);
  if (found && found.agentId !== agentId)
    throw new RoutineRefusedError(
      "Another Bot runs that routine, so it is not yours to change or delete. The person can change it on the Routines page, or ask the Bot that runs it.",
    );
}

/**
 * The routine that was just written, read back as a summary so it can be described.
 *
 * `create` and `update` return a `Routine`, which carries a cron expression and a channel id: the
 * two things this answer must not be. The summary carries the words and the channel's name, so the
 * confirmation is a sentence rather than a row. `ownerUserId` is the connection-derived value the
 * caller already validated — not `routine.ownerUserId` — so "identity always from the connection"
 * holds at this call site too, not just at the write.
 *
 * The re-read is wrapped on its own: the write already landed by the time this runs, so a `listFor`
 * that throws (the routine vanished, or the read itself failed) is not a write that failed, and must
 * not be reported as one — that would tell the model to retry and duplicate the routine. Either way
 * the id is still true, so `fallbackOpening` composes a full sentence around it rather than reusing
 * `opening`, which does not grammatically continue into "Its id is …" for every verb.
 */
async function describeWritten(
  tools: RoutineTools,
  routine: Routine,
  ownerUserId: string,
  opening: string,
  fallbackOpening: string,
): Promise<McpCallResult> {
  let summary: RoutineSummary | undefined;
  try {
    summary = (await tools.listFor(ownerUserId)).find(
      (candidate) => candidate.id === routine.id,
    );
  } catch {
    // The write landed. A confirmation that could not be read is not a write that failed.
  }
  return asResult(
    summary
      ? `${opening} ${inWords(summary, clockOfRun())}`
      : `${fallbackOpening} Its id, for your routine tools only and never shown to the person, is ${routine.id}.`,
  );
}

/**
 * Call one tool.
 *
 * WHOSE ROUTINE IT IS COMES FROM THE CONNECTION, NEVER FROM `args`. A model that could name another
 * Bot's id could schedule work as another Bot; a model that could name another owner could schedule
 * work as another person, into a channel it was never in, on a timer nobody else can see. So
 * `ownerUserId` is `connection.actorId` and `agentId` is `connection.botId`, and an `ownerUserId` or
 * `agentId` in the arguments is simply never read — there is no field for either in the schemas
 * above, and a model that invents one is ignored rather than trusted.
 *
 * Nothing thrown escapes: a refusal from the store is carried through verbatim, because its sentence
 * is the one a model can act on ("at most every 15 minutes" proposes a fix; "invalid cron" does
 * not). These come back as `isError` results rather than as throws, which is what the vendor
 * transports do and what `plugins/tools.ts` expects — it prefixes them with "The vendor reported an
 * error: " and the sentence survives intact, which is the part that matters.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const ownerUserId = connection.actorId?.trim();
  if (!ownerUserId) {
    return failure(
      "A routine belongs to somebody, and this run is not attributed to anybody.",
    );
  }
  const agentId = connection.botId?.trim();
  if (!agentId) {
    return failure("A routine runs as a Bot, and this run does not name one.");
  }
  const block = blocked ? await blocked(ownerUserId, agentId) : null;
  if (block === "everything") {
    return failure(
      "This Bot answers a public chat, so it can't read, set up or change routines, goals or triggers.",
    );
  }
  if (block === "changes" && !toolName.startsWith("list_")) {
    return failure(
      "This account can only chat, so it can't set up or change routines, goals or triggers.",
    );
  }
  if (isTriggerTool(toolName)) {
    try {
      return asResult(
        await callTriggerTool(ownerUserId, agentId, toolName, args),
      );
    } catch (error) {
      if (error instanceof ResponsibilityRefusedError)
        return failure(error.message);
      if (error instanceof ResponsibilityNotFoundError)
        return failure(
          "There is no trigger or goal of yours with that id for me.",
        );
      const message = error instanceof Error ? error.message : String(error);
      return failure(Array.from(message).slice(0, MAX_RUN_ERROR).join(""));
    }
  }
  if (isGoalTool(toolName)) {
    try {
      const answer = await callGoalTool(
        {
          ownerUserId,
          agentId,
          threadId: connection.threadId?.trim() || undefined,
        },
        toolName,
        args,
      );
      return answer.startsWith("Refused.")
        ? failure(answer.slice("Refused.".length).trim())
        : asResult(answer);
    } catch (error) {
      // The conversation a new goal reports into is chosen by the routine store's rule, and so is
      // its refusal: which conversations there are to choose from.
      if (
        error instanceof RoutineRefusedError ||
        error instanceof ResponsibilityRefusedError
      )
        return failure(error.message);
      if (error instanceof ResponsibilityNotFoundError)
        return failure("There is no goal of yours with that id for me.");
      const message = error instanceof Error ? error.message : String(error);
      return failure(Array.from(message).slice(0, MAX_RUN_ERROR).join(""));
    }
  }
  const tools = installed;
  if (!tools) {
    return failure("Routines is not available in this deployment.");
  }

  try {
    if (toolName === "create_routine") {
      const instruction = stringArg(args, "instruction");
      if (!instruction) {
        return failure("A routine needs an instruction to carry out.");
      }
      if (args.maxToolCalls !== undefined && !toolCallLimit(args.maxToolCalls))
        return failure(BAD_TOOL_CALLS);
      if (args.maxMinutes !== undefined && !minutesLimit(args.maxMinutes))
        return failure(BAD_MINUTES);
      const cron = stringArg(args, "cron");
      if (!cron) {
        return failure(
          "A routine needs a schedule: five cron fields, `minute hour day-of-month month day-of-week`.",
        );
      }
      const routine = await tools.create({
        ownerUserId,
        agentId,
        instruction,
        title: stringArg(args, "title"),
        goalId: stringArg(args, "goalId")?.trim(),
        cron,
        /*
         * The Bot's zone, else the person's own: the one their browser said for the run making this
         * call (`person-time-zone.ts`), which a run's tool calls carry in their continuation. With
         * neither, absent means absent: the store owns the UTC default, and guessing a zone here
         * would put a zone nobody chose on a routine that then fires at the wrong hour for ever.
         */
        timezone:
          stringArg(args, "timezone") ??
          runTimeZone(currentApprovalContext()?.forwardedProps),
        channelId: stringArg(args, "channelId"),
        ...(args.freshContext === true ? { freshContext: true } : {}),
        ...(toolCallLimit(args.maxToolCalls)
          ? { maxToolCalls: toolCallLimit(args.maxToolCalls) }
          : {}),
        ...(minutesLimit(args.maxMinutes)
          ? { maxMinutes: minutesLimit(args.maxMinutes) }
          : {}),
        // From the run, like the owner and the Bot: the conversation it was asked in.
        threadId: connection.threadId?.trim() || undefined,
      });
      return await describeWritten(
        tools,
        routine,
        ownerUserId,
        "That routine is set:",
        "That routine is set.",
      );
    }

    if (toolName === "list_routines") {
      const all = await tools.listFor(ownerUserId);
      const summaries = all.filter((one) => one.agentId === agentId);
      const elsewhere = othersRun(all.length - summaries.length);
      if (summaries.length === 0) {
        // Said in words, not returned as an empty string: an empty result reads to a model as "the
        // tool had nothing to say" and gets filled in from memory.
        return asResult(
          ["You run no routines for this person.", ...elsewhere].join(" "),
        );
      }
      const clock = clockOfRun();
      return asResult(
        [
          ...summaries.map((one) => `- ${inWords(one, clock)}`),
          ...elsewhere,
        ].join("\n"),
      );
    }

    if (toolName === "update_routine") {
      const id = stringArg(args, "id");
      if (!id) {
        return failure(
          "Say which routine to change, by the id from list_routines.",
        );
      }
      if (
        args.maxToolCalls !== undefined &&
        args.maxToolCalls !== null &&
        !toolCallLimit(args.maxToolCalls)
      )
        return failure(BAD_TOOL_CALLS);
      if (
        args.maxMinutes !== undefined &&
        args.maxMinutes !== null &&
        !minutesLimit(args.maxMinutes)
      )
        return failure(BAD_MINUTES);
      const patch: RoutinePatch = {};
      const title = stringArg(args, "title");
      if (title !== undefined) patch.title = title;
      const instruction = stringArg(args, "instruction");
      if (instruction !== undefined) patch.instruction = instruction;
      const cron = stringArg(args, "cron");
      if (cron !== undefined) patch.cron = cron;
      const timezone = stringArg(args, "timezone");
      if (timezone !== undefined) patch.timezone = timezone;
      const channelId = stringArg(args, "channelId");
      if (channelId !== undefined) patch.channelId = channelId;
      const goalId = stringArg(args, "goalId")?.trim();
      if (goalId !== undefined) patch.goalId = goalId;
      if (typeof args.enabled === "boolean") patch.enabled = args.enabled;
      if (typeof args.freshContext === "boolean")
        patch.freshContext = args.freshContext;
      if (args.maxToolCalls === null) patch.maxToolCalls = null;
      else if (toolCallLimit(args.maxToolCalls))
        patch.maxToolCalls = toolCallLimit(args.maxToolCalls);
      if (args.maxMinutes === null) patch.maxMinutes = null;
      else if (minutesLimit(args.maxMinutes))
        patch.maxMinutes = minutesLimit(args.maxMinutes);

      // An empty patch is not a change, and sending it would answer "changed" having changed
      // nothing — which a model will report to somebody as done.
      if (Object.keys(patch).length === 0) {
        return failure("Say what to change about that routine.");
      }

      await ownRoutine(tools, ownerUserId, agentId, id);
      const routine = await tools.update(ownerUserId, id, patch);
      return await describeWritten(
        tools,
        routine,
        ownerUserId,
        "That routine now reads:",
        "That routine is updated.",
      );
    }

    if (toolName === "delete_routine") {
      const id = stringArg(args, "id");
      if (!id) {
        return failure(
          "Say which routine to delete, by the id from list_routines.",
        );
      }
      await ownRoutine(tools, ownerUserId, agentId, id);
      await tools.remove(ownerUserId, id);
      return asResult("That routine is deleted. It will not run again.");
    }

    return failure(
      `${toolName} is not a tool Routines implements. The stored tool list is out of date; refresh it on the ${appsPage()} page.`,
    );
  } catch (error) {
    /*
     * The store's sentence, unchanged and unprefixed. It is written for a model to act on: the
     * frequency floor, the conversation it is not in, the conversations it must ask the person to
     * choose between. Rewording it here would turn an actionable refusal into a vague one.
     */
    if (error instanceof RoutineRefusedError) return failure(error.message);
    // A routine that is not yours is a routine that does not exist, which is the store's rule; this
    // is the same fact said to somebody who is holding an id.
    if (error instanceof RoutineNotFoundError) {
      return failure("There is no routine of yours with that id.");
    }
    // Anything else is a bug or a broken database, and it still has to come back as a sentence
    // rather than as a thrown error mid-turn. Capped at the store's own refusal cap, in code
    // points like the store caps a run's error, so a message carrying an emoji cannot be cut
    // mid-surrogate-pair.
    const message = error instanceof Error ? error.message : String(error);
    return failure(Array.from(message).slice(0, MAX_RUN_ERROR).join(""));
  }
}
