import { randomUUID } from "node:crypto";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { BOT_MODEL_MAX } from "../agents/bot-model";
import {
  BOT_INSTRUCTIONS_MAX,
  ROLE_DESCRIPTION_MAX,
} from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import { ROUTINE_MAX_MINUTES } from "../routines/limits";
import {
  RoutineNotFoundError,
  RoutineRefusedError,
  type RoutineStore,
} from "../routines/store";
import {
  ALL_BOTS,
  API_TOKEN_DEFAULT_DAYS,
  API_TOKEN_MAX_DAYS,
  type ApiTokenStore,
  type ApiTokenVariables,
  allBotsRefusal,
  createTokenOrUser,
  LIVE_TOKENS_PER_PERSON,
} from "./api-tokens";
import { createOpenTagTransport, type OpenTagTransport } from "./opentag";
import {
  handleOpenTagRun,
  type OpenTagAgentDeps,
  type PairedApprovals,
} from "./opentag-agent";
import type { ProposalStore } from "./proposals";
import { createExpoPushTransport } from "./push";
import type { DeliveryRouter } from "./router";
import type { DeliveryStore } from "./store";
import {
  createTwilioTransport,
  smsOptKeyword,
  type TwilioTransport,
  verifyTwilioRequest,
} from "./twilio";
import {
  DeliveryNotFoundError,
  DeliveryRefusedError,
  type DeliveryScope,
} from "./types";
import { reached, stage, timedStages } from "../telemetry/stage-timing";
export type DeliveryScopeResolver = (
  owner: string,
  channelId: string,
  agentId: string,
) => Promise<DeliveryScope | null>;
const targetSchema = z.strictObject({
  channelId: z.string().min(1),
  agentId: z.string().min(1),
});
async function ownedScope(
  resolve: DeliveryScopeResolver,
  owner: string,
  target: { channelId: string; agentId: string },
) {
  const scope = await resolve(owner, target.channelId, target.agentId);
  if (
    !scope ||
    scope.ownerUserId !== owner ||
    scope.channelId !== target.channelId ||
    scope.agentId !== target.agentId
  )
    throw new DeliveryRefusedError(
      "Choose an accessible Bot in your conversation.",
    );
  return scope;
}
function errorRoutes<E extends { Variables: AppVariables }>(routes: Hono<E>) {
  routes.onError((error, context) => {
    if (error instanceof DeliveryNotFoundError)
      return context.json({ error: error.message }, 404);
    if (
      error instanceof DeliveryRefusedError ||
      error instanceof z.ZodError ||
      error instanceof SyntaxError
    )
      return context.json(
        {
          error:
            error instanceof DeliveryRefusedError
              ? error.message
              : "Supply a valid request.",
        },
        400,
      );
    console.error(
      JSON.stringify({ type: "delivery-route-error", errorType: error.name }),
    );
    return context.json({ error: "Delivery is unavailable. Try again." }, 503);
  });
}
/**
 * What a person's API tokens need (delivery/api-tokens.ts). Absent where they are not offered: no
 * token is accepted, none can be made, and no conversation can be started from here.
 */
export type ApiTokenDeps = {
  store: ApiTokenStore;
  person: Parameters<typeof createTokenOrUser>[0]["person"];
  /** Whether this Bot is one the person can talk to, asked before a token is made for it. */
  reachesBot(owner: string, agentId: string): Promise<boolean>;
  /** Where a Bot's routines are set, listed and stopped from a token. Absent: none can be. */
  routines?: RoutineStore;
  /** What tokens have asked their person to create. Absent: no token can propose. */
  proposals?: ProposalStore;
  /**
   * What an app may show of a Bot the person can talk to, or null for one they cannot. Absent: a
   * token cannot list its Bots.
   *
   * `model` is the Bot's own model, or null when it follows the deployment's default; left out for
   * a Bot that runs somewhere else and chooses its own. Given to any token that reaches the Bot,
   * unlike what the Bot is told: which model a Bot runs on is what a dashboard of costs needs, and
   * needing a token that may also propose changes just to read it gave a reader a writer's token.
   */
  bot?(
    owner: string,
    agentId: string,
  ): Promise<{
    id: string;
    name: string;
    title: string;
    model?: string | null;
  } | null>;
  /**
   * What one Bot is told and which MCP servers' tools it may use, or null for a Bot the person
   * cannot reach. For a token that proposes changes to it, which has to know what is there first:
   * the instructions it would replace, and the address a server was added under. An address is
   * given without its query, where a key may ride. Absent: a token cannot read a Bot.
   */
  botDetail?(owner: string, agentId: string): Promise<BotDetail | null>;
  /**
   * The models a Bot may be given. Read when a token asks for one, so an ask for a model nobody
   * could approve is refused where the asker can read why. Absent: any name is filed, and the
   * Bot's own save refuses one that is not offered.
   */
  botModels?(): Promise<BotModels>;
  /**
   * Whether this deployment can give one Bot a computer of its own. Read when a token asks for one,
   * so an ask nobody could approve is refused where the asker can read why. Absent: the ask is
   * filed, and the Bot's own save refuses it.
   */
  canIsolate?(): boolean;
  /**
   * Sets a Bot's own model at once, null for the default, as the token's person. Throws for a Bot
   * they may not change. Unlike what a Bot is told or may use, this waits on nobody's approval: a
   * model is one of the few this deployment offers, changes nothing a Bot can reach, and is put
   * back by the same call, and trying a Bot on another model is what a developer does many times
   * an hour. `token` is the grant that asked, for the audit trail. Absent: no token sets a model.
   */
  setBotModel?(
    owner: string,
    agentId: string,
    model: string | null,
    token: string,
  ): Promise<void>;
  /** A new conversation between the person and one Bot. */
  startConversation(
    owner: string,
    agentId: string,
  ): Promise<{ id: string; agentIds: string[] }>;
  /**
   * Counts one message sent by the review account's token against its day, false when none is left.
   * Absent: such a token sends nothing.
   */
  reviewMessage?(grantId: string): Promise<boolean>;
  /**
   * The person's principal Bot, made if they have none yet. Every token of theirs reaches it, and
   * the list a token reads names it first. Absent: nobody here is given one.
   */
  principalBot?(owner: string): Promise<string | null>;
  /** Every Bot the person can talk to, for a token made for all of their Bots. */
  allBots?(owner: string): Promise<string[]>;
};
/** One Bot as a proposing token reads it. */
export type BotDetail = {
  id: string;
  name: string;
  title: string;
  /** What it does, as people see it. */
  description: string;
  /** What it is told beyond that, or null when what it does is all it runs on. */
  instructions: string | null;
  /** The MCP servers it holds a grant on, each with the tools it may use, by name. */
  servers: { title: string; url: string; tools: string[] }[];
  /**
   * Whether its owner asked for a computer of its own (`propose_bot_isolated`). What was asked, not
   * whether it is in effect: an admin's switch or the deployment can leave it on a shared computer.
   */
  isolated: boolean;
  /**
   * Whether it is given the browser on its computer (`propose_bot_browser`). False leaves it its
   * files and shell.
   */
  browser: boolean;
  /**
   * The model it runs on when nobody picked one for the conversation: its own, or null for the
   * deployment's default. Absent for a Bot that runs somewhere else and chooses its own.
   */
  model?: string | null;
  /** What `model` may be set to (`propose_bot_model`), and the default a null means. */
  models?: BotModels;
};

/** The models a Bot may be given, as the catalogue offers them to this deployment's people. */
export type BotModels = {
  default: string;
  available: { id: string; label: string }[];
};

const OTHER_BOT = "This token is not for that Bot.";
type SentMessage = NonNullable<Awaited<ReturnType<DeliveryStore["inbox"]>>>;
/** How often a message's event stream reads its row with nothing to tell it of a change. */
const EVENTS_POLL_MS = 500;
/** And with something to tell it, where this only covers a notification that was lost. */
const EVENTS_WATCHED_POLL_MS = 3_000;
/** Under the 10 s after which the server closes a response that has sent nothing. */
const EVENTS_BEAT_MS = 5_000;
/** A stream is closed after this long whatever the turn is doing; the app opens another. */
const EVENTS_MAX_MS = 10 * 60_000;
export function createDeliveryRoutes(deps: {
  store: DeliveryStore;
  router: Pick<DeliveryRouter, "receiveNative">;
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>;
  apiTokens?: ApiTokenDeps;
  scopeFor: DeliveryScopeResolver;
  listConversations(
    owner: string,
    cursor?: string,
  ): Promise<{ channels: unknown[]; nextCursor: string | null }>;
  history(scope: DeliveryScope): Promise<unknown>;
  /**
   * Hear that a message may have changed, from whichever instance changed it, until the returned
   * function is called. Absent: a message's event stream follows it by polling alone.
   */
  watchMessage?(id: string, onChange: () => void): () => void;
  /**
   * Delete one of the person's conversations, as the app's own delete does: hidden for everyone
   * in it, the thread kept. `reach` is a token's Bots, and a conversation none of them is in is
   * not the token's to delete. False when there is no such conversation for them. Absent: nothing
   * is deleted from here.
   */
  deleteConversation?(
    owner: string,
    channelId: string,
    reach?: string[],
  ): Promise<boolean>;
  /** The OpenTag pairing. Named `slack` for the existing assembly; it serves Slack and Teams. */
  slack?: OpenTagTransport;
  twilio?: TwilioTransport;
  pushProjectId?: string;
}) {
  const routes = new Hono<{ Variables: ApiTokenVariables }>();
  /*
   * WHERE THE TIME GOES BEFORE A QUESTION IS QUEUED. A page that asks a Bot starts a conversation
   * and then sends into it, and each took most of a second. One line for each of those two, with
   * the time signing in took and each read after it. Opened before signing in so that is counted.
   */
  routes.use("*", (c, next) => {
    const route =
      c.req.method !== "POST"
        ? null
        : /\/conversations$/.test(c.req.path)
          ? "start"
          : /\/conversations\/[^/]+\/messages$/.test(c.req.path)
            ? "send"
            : null;
    return route
      ? timedStages("delivery-route-timing", { route }, () => next())
      : next();
  });
  routes.use(
    "*",
    createTokenOrUser({
      requireUser: deps.requireUser,
      tokens: deps.apiTokens?.store,
      person: async (userId) => deps.apiTokens?.person(userId),
      ...(deps.apiTokens?.principalBot
        ? { principalBot: deps.apiTokens.principalBot }
        : {}),
      ...(deps.apiTokens?.allBots ? { allBots: deps.apiTokens.allBots } : {}),
    }),
    // Room for a proposal's instructions at their longest in a script that takes three bytes a
    // character, with the rest of the proposal beside them.
    bodyLimit({ maxSize: 128 * 1024 }),
  );
  errorRoutes(routes);
  routes.use("*", (_c, next) => {
    reached("signedIn");
    return next();
  });
  /*
   * THE REVIEW ACCOUNT'S TOKEN CHATS AND NOTHING ELSE. No routine, which would keep running after the
   * review, and no proposal. Messages are counted against its day, which is the whole limit on what
   * a password can make a Bot do. Checked here, before any route, so a route added later is covered.
   */
  routes.use("*", async (c, next) => {
    const grant = c.var.apiToken;
    if (!grant?.review && !grant?.namedBotsOnly) return next();
    const path = c.req.path;
    /*
     * SO DOES A TOKEN KEPT TO ITS NAMED BOTS. It sits behind a page strangers use, and its Bots act
     * on nothing for that reason (`answersStrangers` in index.ts). Whoever got hold of it must not be
     * able to set up through these routes what its Bots are refused in a conversation.
     */
    if (/\/routines(\/|$)/.test(path) || /\/proposals(\/|$)/.test(path))
      return c.json(
        {
          error: grant.review
            ? "This account can only chat."
            : "This token can only chat.",
        },
        403,
      );
    // Nor may it delete: the page it sits behind lets strangers talk, not clear what was said.
    if (
      grant.namedBotsOnly &&
      c.req.method === "DELETE" &&
      /\/conversations\/[^/]+$/.test(path)
    )
      return c.json({ error: "This token can only chat." }, 403);
    if (!grant.review) return next();
    if (
      c.req.method === "POST" &&
      /\/conversations\/[^/]+\/messages$/.test(path)
    ) {
      const counted =
        grant.grantId !== null &&
        (await deps.apiTokens?.reviewMessage?.(grant.grantId));
      if (!counted)
        return c.json(
          { error: "This account has sent all its messages for today." },
          429,
        );
    }
    return next();
  });
  /** Whether the request may address this Bot: always with a session, by its list with a token. */
  const reaches = (c: Context<{ Variables: ApiTokenVariables }>, id: string) =>
    !c.var.apiToken || c.var.apiToken.agentIds.includes(id);
  if (deps.apiTokens) {
    const tokens = deps.apiTokens;
    // Made, listed and ended with a session only: the guard reads no token on these paths.
    routes.get("/tokens", async (c) =>
      c.json({ tokens: await tokens.store.list(c.var.actor.id) }),
    );
    routes.post("/tokens", async (c) => {
      const input = z
        .strictObject({
          label: z.string().trim().min(1).max(80),
          agentIds: z.array(z.string().min(1).max(200)).min(1).max(20),
          canPropose: z.boolean().default(false),
          namedBotsOnly: z.boolean().default(false),
          days: z
            .number()
            .int()
            .min(1)
            .max(API_TOKEN_MAX_DAYS)
            .default(API_TOKEN_DEFAULT_DAYS),
        })
        .parse(await c.req.json());
      const refusal = allBotsRefusal(input.agentIds, input.namedBotsOnly);
      if (refusal) throw new DeliveryRefusedError(refusal);
      for (const agentId of input.agentIds)
        if (
          agentId !== ALL_BOTS &&
          !(await tokens.reachesBot(c.var.actor.id, agentId))
        )
          throw new DeliveryRefusedError("Choose Bots you can talk to.");
      const made = await tokens.store.mint(c.var.actor.id, input);
      if (!made)
        throw new DeliveryRefusedError(
          `You already have ${LIVE_TOKENS_PER_PERSON} tokens. Revoke one first.`,
        );
      // The only time the token itself is sent.
      return c.json({ token: made.token, ...made.view }, 201);
    });
    routes.delete("/tokens/:id", async (c) => {
      if (!(await tokens.store.revoke(c.var.actor.id, c.req.param("id"))))
        throw new DeliveryNotFoundError("No such token.");
      return c.body(null, 204);
    });
    /*
     * The Bots a token is for. A token already names them by id; this adds only what a person would
     * see of each. A Bot the person can no longer talk to is left out, so the list never offers one
     * a message would be refused for. A signed-in session has the app's own list and is sent there.
     *
     * The person's principal Bot comes first and says so, so an app can open straight to it.
     */
    routes.get("/bots", async (c) => {
      const grant = c.var.apiToken;
      if (!grant || !tokens.bot) throw new DeliveryNotFoundError("Not found.");
      const lookup = tokens.bot;
      const found = await Promise.all(
        grant.agentIds.map((agentId) => lookup(c.var.actor.id, agentId)),
      );
      // What a null model means, and the names of the models, where any Bot listed says its model.
      const models = found.some((bot) => bot !== null && "model" in bot)
        ? await tokens.botModels?.()
        : undefined;
      return c.json({
        ...(models ? { models } : {}),
        bots: found
          .filter((bot) => bot !== null)
          .map((bot) =>
            bot.id === grant.principalAgentId
              ? { ...bot, principal: true }
              : bot,
          )
          .sort(
            (a, b) =>
              Number(b.id === grant.principalAgentId) -
              Number(a.id === grant.principalAgentId),
          ),
      });
    });
    /**
     * One Bot in full, for a token that may propose: what it is told and what it may use. Only a
     * proposing token reads this, since it is what a proposal is written against and nothing a
     * conversation needs.
     */
    routes.get("/bots/:id", async (c) => {
      const grant = c.var.apiToken;
      if (!grant || !tokens.botDetail)
        throw new DeliveryNotFoundError("Not found.");
      if (!grant.canPropose)
        return c.json(
          {
            error: "This token may not propose, so it reads no Bot in full.",
          },
          403,
        );
      const agentId = c.req.param("id");
      if (!reaches(c, agentId)) return c.json({ error: OTHER_BOT }, 403);
      const found = await tokens.botDetail(c.var.actor.id, agentId);
      if (!found) throw new DeliveryNotFoundError("No such Bot.");
      return c.json({ bot: found });
    });
    /**
     * Sets the Bot's own model, at once. For a token that may propose, since it is a change; the
     * one change such a token makes without the person's answer (see `setBotModel`).
     */
    routes.put("/bots/:id/model", async (c) => {
      const grant = c.var.apiToken;
      if (!grant || !tokens.setBotModel || !tokens.bot)
        throw new DeliveryNotFoundError("Not found.");
      if (!grant.canPropose)
        return c.json(
          { error: "This token may not propose, so it changes no Bot." },
          403,
        );
      const agentId = c.req.param("id");
      if (!reaches(c, agentId)) return c.json({ error: OTHER_BOT }, 403);
      const { model } = z
        .strictObject({
          model: z.string().trim().min(1).max(BOT_MODEL_MAX).nullable(),
        })
        .parse(await c.req.json());
      const bot = await tokens.bot(c.var.actor.id, agentId);
      if (!bot) throw new DeliveryNotFoundError("No such Bot.");
      if (!("model" in bot))
        throw new DeliveryRefusedError(
          "This Bot runs somewhere else and chooses its own model.",
        );
      const offered = await tokens.botModels?.();
      if (
        model !== null &&
        offered &&
        !offered.available.some((each) => each.id === model)
      )
        throw new DeliveryRefusedError(
          `That model isn't available here. Choose one of: ${offered.available.map((each) => each.id).join(", ")}.`,
        );
      await tokens.setBotModel(
        c.var.actor.id,
        agentId,
        model,
        grant.grantId ?? grant.id,
      );
      return c.json({
        bot: { id: bot.id, name: bot.name, was: bot.model ?? null, model },
        ...(offered ? { models: offered } : {}),
      });
    });
    /*
     * STARTS A CONVERSATION, AND WITH `text` SENDS ITS FIRST MESSAGE TOO. A page that asks a Bot
     * always did both, as two calls, and each signed the token in and crossed to the database again
     * before the question was queued. The message goes through every check a message sent into the
     * conversation afterwards goes through, in the same order; only the second request is saved.
     */
    routes.post("/conversations", async (c) => {
      const { agentId, text, externalId } = z
        .strictObject({
          agentId: z.string().min(1),
          text: z.string().trim().min(1).max(16_000).optional(),
          externalId: z.string().uuid().optional(),
        })
        .parse(await c.req.json());
      if (!reaches(c, agentId)) return c.json({ error: OTHER_BOT }, 403);
      if (
        !(await stage("reachesBot", () =>
          tokens.reachesBot(c.var.actor.id, agentId),
        ))
      )
        throw new DeliveryRefusedError("Choose a Bot you can talk to.");
      /*
       * The review account's day is counted by path, above, for a message sent into a conversation.
       * This one arrives by another path and is counted here, before anything is made.
       */
      const grant = c.var.apiToken;
      if (text !== undefined && grant?.review) {
        const counted =
          grant.grantId !== null &&
          (await tokens.reviewMessage?.(grant.grantId));
        if (!counted)
          return c.json(
            { error: "This account has sent all its messages for today." },
            429,
          );
      }
      const made = await stage("startConversation", () =>
        tokens.startConversation(c.var.actor.id, agentId),
      );
      const conversation = { id: made.id, agentIds: made.agentIds };
      if (text === undefined) return c.json({ conversation }, 201);
      const scope = await stage("scope", () =>
        ownedScope(deps.scopeFor, c.var.actor.id, {
          channelId: made.id,
          agentId,
        }),
      );
      const message = await stage("receive", () =>
        deps.router.receiveNative(scope, text, externalId ?? randomUUID()),
      );
      return c.json({ conversation, message }, 201);
    });
    /*
     * Proposals. A token that may propose asks its person to create a Bot, add a server, or change
     * the instructions, add to the tools, set the model, the audience, the computer or the browser of a Bot the token reaches. It does none of these: the person answers in the app, which calls the same endpoints a click would. These
     * routes only keep the question and the answer.
     */
    const proposals = tokens.proposals;
    if (proposals) {
      const serverPayload = z.strictObject({
        title: z.string().trim().min(1).max(80),
        url: z
          .string()
          .trim()
          .max(2000)
          .refine((value) => {
            try {
              return new URL(value).protocol === "https:";
            } catch {
              return false;
            }
          }, "The address must start with https://."),
        // The proposer's word that the server answers only to a key. The card then asks the person
        // for it before adding. The key itself is never in a proposal: it is typed on the card.
        needsKey: z.boolean().optional(),
      });
      const botPayload = z.strictObject({
        name: z.string().trim().min(1).max(80),
        title: z.string().trim().max(120).optional(),
        roleDescription: z.string().trim().min(1).max(ROLE_DESCRIPTION_MAX),
        // What it is told beyond what it does. Shown whole on the card, where the person can edit it.
        instructions: z
          .string()
          .trim()
          .min(1)
          .max(BOT_INSTRUCTIONS_MAX)
          .optional(),
        skills: z.array(z.string().min(1).max(100)).max(10).optional(),
        // Servers the Bot would use. The person sees them on the card and nothing is attached until they approve.
        servers: z
          .array(
            serverPayload.extend({
              // The actions to turn on for the Bot, by name. Shown on the card, so the person
              // approves each one; a server's own read-only label is not believed.
              tools: z.array(z.string().min(1).max(100)).max(20).optional(),
            }),
          )
          .max(3)
          .optional(),
      });
      const proposalInput = z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("bot"), payload: botPayload }),
        z.strictObject({
          kind: z.literal("mcp_server"),
          payload: serverPayload,
        }),
        // New instructions for a Bot that exists. Only the instructions: its name, who sees it and
        // what it may use are not a token's to ask for. `instructions` is the text the Bot is to be
        // told, and the card decides where it goes: over the Bot's instructions when it has some,
        // over what it does when that is all it runs on. `roleDescription` is the older spelling,
        // which always replaces what it does.
        z.strictObject({
          kind: z.literal("bot_edit"),
          payload: z.union([
            z.strictObject({
              agentId: z.string().min(1).max(200),
              roleDescription: z
                .string()
                .trim()
                .min(1)
                .max(ROLE_DESCRIPTION_MAX),
            }),
            z.strictObject({
              agentId: z.string().min(1).max(200),
              instructions: z.string().trim().min(1).max(BOT_INSTRUCTIONS_MAX),
            }),
          ]),
        }),
        // More of a server's tools for a Bot that exists, by name. Only a server the person has
        // already added, which the card checks: this adds no server and sends no credential. It
        // turns tools on and never off, so the most an approved ask can do is what the card lists.
        z.strictObject({
          kind: z.literal("bot_tools"),
          payload: z.strictObject({
            agentId: z.string().min(1).max(200),
            url: serverPayload.shape.url,
            tools: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
          }),
        }),
        // The model a Bot that exists runs on when nobody picked one for the conversation, or null
        // for the deployment's default. The card calls the Bot's own save, which is where a model
        // that is not offered is refused, so approving cannot set what a person's click could not.
        z.strictObject({
          kind: z.literal("bot_model"),
          payload: z.strictObject({
            agentId: z.string().min(1).max(200),
            model: z.string().trim().min(1).max(BOT_MODEL_MAX).nullable(),
          }),
        }),
        // Whether a Bot that exists has a computer of its own. The card calls the Bot's own save,
        // which is where the owner's "Isolated Bots" switch is asked, so approving cannot tick what
        // a person's click could not.
        z.strictObject({
          kind: z.literal("bot_isolated"),
          payload: z.strictObject({
            agentId: z.string().min(1).max(200),
            isolated: z.boolean(),
          }),
        }),
        // Whether a Bot that exists is given the browser on its computer. The card calls the Bot's
        // own save, so who may change the Bot is decided where a person's click is.
        z.strictObject({
          kind: z.literal("bot_browser"),
          payload: z.strictObject({
            agentId: z.string().min(1).max(200),
            browser: z.boolean(),
          }),
        }),
        // Deleting a Bot that exists. The card names the Bot and calls the Bot page's own delete,
        // so who may delete it is decided where a person's click is, and nothing is deleted by
        // the ask itself.
        z.strictObject({
          kind: z.literal("bot_delete"),
          payload: z.strictObject({
            agentId: z.string().min(1).max(200),
          }),
        }),
        // Who a Bot that exists is published to: the whole team, or named people and groups. The
        // card shows every name and calls the Bot page's own publish, so the rules about who may
        // publish, and about a shared account the Bot uses, are the ones a person's click meets.
        z.strictObject({
          kind: z.literal("bot_audience"),
          payload: z.union([
            z.strictObject({
              agentId: z.string().min(1).max(200),
              audience: z.literal("team"),
            }),
            z
              .strictObject({
                agentId: z.string().min(1).max(200),
                audience: z.literal("people"),
                emails: z.array(z.email().max(320)).max(50).default([]),
                groups: z
                  .array(z.string().trim().min(1).max(200))
                  .max(20)
                  .default([]),
              })
              .refine(
                (value) => value.emails.length + value.groups.length > 0,
                "Name at least one person or group.",
              ),
          ]),
        }),
      ]);
      const fromToken = (c: Context<{ Variables: ApiTokenVariables }>) =>
        c.var.apiToken;
      routes.post("/proposals", async (c) => {
        const grant = fromToken(c);
        if (!grant?.canPropose)
          return c.json(
            {
              error:
                "This token may not propose. Make one with that turned on.",
            },
            403,
          );
        const input = proposalInput.parse(await c.req.json());
        // A token asks about its own Bots only, and only ones the person can still reach.
        if (
          input.kind === "bot_edit" ||
          input.kind === "bot_tools" ||
          input.kind === "bot_model" ||
          input.kind === "bot_isolated" ||
          input.kind === "bot_browser" ||
          input.kind === "bot_delete" ||
          input.kind === "bot_audience"
        ) {
          if (!reaches(c, input.payload.agentId))
            return c.json({ error: OTHER_BOT }, 403);
          if (!(await tokens.reachesBot(c.var.actor.id, input.payload.agentId)))
            throw new DeliveryNotFoundError("No such Bot.");
        }
        // A model nobody could approve is refused here, with the ones that could be.
        if (input.kind === "bot_model" && input.payload.model !== null) {
          const asked = input.payload.model;
          const offered = await tokens.botModels?.();
          if (offered && !offered.available.some((model) => model.id === asked))
            throw new DeliveryRefusedError(
              `That model isn't available here. Choose one of: ${offered.available.map((model) => model.id).join(", ")}.`,
            );
        }
        // A computer of its own that this deployment cannot make is refused here. Turning it off
        // is always allowed, as it is on the Bot's page.
        if (
          input.kind === "bot_isolated" &&
          input.payload.isolated &&
          tokens.canIsolate?.() === false
        )
          throw new DeliveryRefusedError(
            "This Principal AI can't give a Bot a computer of its own.",
          );
        // An app token changes every hour, so what it asked is kept under its grant.
        const made = await proposals.create(
          c.var.actor.id,
          grant.grantId ?? grant.id,
          input,
        );
        if (!made.ok)
          throw new DeliveryRefusedError(
            made.reason === "too_many_waiting"
              ? "Too many proposals are waiting for an answer. Ask the person to answer some first."
              : "This token has proposed as much as it may today.",
          );
        return c.json({ proposal: made.proposal }, 201);
      });
      // Where the token reads what came of its own ask. Never another token's.
      routes.get("/proposals/:id", async (c) => {
        const grant = fromToken(c);
        const found = await proposals.find(
          c.var.actor.id,
          c.req.param("id"),
          grant ? (grant.grantId ?? grant.id) : undefined,
        );
        if (!found) throw new DeliveryNotFoundError("No such proposal.");
        return c.json({ proposal: found });
      });
      // The person's side: a session only, so a token cannot list or answer anything.
      routes.get("/proposals", async (c) => {
        if (fromToken(c))
          return c.json({ error: "Answer proposals in the app." }, 403);
        return c.json({ proposals: await proposals.pending(c.var.actor.id) });
      });
      routes.post("/proposals/:id/resolve", async (c) => {
        if (fromToken(c))
          return c.json({ error: "Answer proposals in the app." }, 403);
        const input = z
          .strictObject({
            status: z.enum(["approved", "declined"]),
            result: z.record(z.string(), z.unknown()),
          })
          .parse(await c.req.json());
        if (
          !(await proposals.resolve(c.var.actor.id, c.req.param("id"), input))
        )
          throw new DeliveryNotFoundError(
            "That proposal is no longer waiting.",
          );
        return c.body(null, 204);
      });
    }
    /*
     * Routines, for a token. A routine posts into a conversation, so these live under one. They
     * go through the same store as the Routines page and `create_routine`: the same frequency
     * floor, cap, instruction rules and audit trail, with the person as the owner. A token reaches
     * only the routines of its own Bots.
     */
    const routineStore = tokens.routines;
    if (routineStore) {
      const asRefusal = async <T>(work: Promise<T>): Promise<T> => {
        try {
          return await work;
        } catch (error) {
          if (error instanceof RoutineNotFoundError)
            throw new DeliveryNotFoundError(error.message);
          if (error instanceof RoutineRefusedError)
            throw new DeliveryRefusedError(error.message);
          throw error;
        }
      };
      const mine = async (
        c: Context<{ Variables: ApiTokenVariables }>,
        conversation: string,
      ) =>
        (await routineStore.listFor(c.var.actor.id)).filter(
          (routine) =>
            routine.channelId === conversation && reaches(c, routine.agentId),
        );
      const routineView = (
        routine: Awaited<ReturnType<typeof mine>>[number],
      ) => ({
        id: routine.id,
        bot: routine.agentId,
        title: routine.title,
        schedule: routine.schedule,
        timezone: routine.timezone,
        instruction: routine.instruction,
        enabled: routine.enabled,
        // Null is the default of 5.
        maxMinutes: routine.maxMinutes,
        freshContext: routine.freshContext,
        nextRunAt: routine.nextRunAt,
        lastRun: routine.lastRun,
      });
      const minutes = z.number().int().min(1).max(ROUTINE_MAX_MINUTES);
      routes.get("/conversations/:id/routines", async (c) =>
        c.json({
          routines: (await mine(c, c.req.param("id"))).map(routineView),
        }),
      );
      routes.post("/conversations/:id/routines", async (c) => {
        const input = z
          .strictObject({
            agentId: z.string().min(1),
            cron: z.string().trim().min(1).max(100),
            instruction: z.string().min(1),
            title: z.string().optional(),
            timezone: z.string().max(100).optional(),
            maxMinutes: minutes.optional(),
            freshContext: z.boolean().optional(),
          })
          .parse(await c.req.json());
        if (!reaches(c, input.agentId))
          return c.json({ error: OTHER_BOT }, 403);
        const routine = await asRefusal(
          routineStore.create({
            ownerUserId: c.var.actor.id,
            agentId: input.agentId,
            channelId: c.req.param("id"),
            instruction: input.instruction,
            cron: input.cron,
            title: input.title,
            timezone: input.timezone,
            maxMinutes: input.maxMinutes,
            freshContext: input.freshContext,
          }),
        );
        const found = (await mine(c, c.req.param("id"))).find(
          (row) => row.id === routine.id,
        );
        return c.json(
          { routine: found ? routineView(found) : { id: routine.id } },
          201,
        );
      });
      routes.put(
        "/conversations/:id/routines/:routineId/enabled",
        async (c) => {
          const { enabled } = z
            .strictObject({ enabled: z.boolean() })
            .parse(await c.req.json());
          const id = c.req.param("routineId");
          if (!(await mine(c, c.req.param("id"))).some((row) => row.id === id))
            throw new DeliveryNotFoundError("No such routine.");
          await asRefusal(routineStore.setEnabled(c.var.actor.id, id, enabled));
          return c.json({ enabled });
        },
      );
      /*
       * How long one firing may take. It is the one limit a token may change: work that is long on
       * purpose is cut off at the default, and nothing else about a routine made from outside can
       * be put right without it. Null puts the default back.
       */
      routes.put(
        "/conversations/:id/routines/:routineId/time-limit",
        async (c) => {
          const { maxMinutes } = z
            .strictObject({ maxMinutes: minutes.nullable() })
            .parse(await c.req.json());
          const id = c.req.param("routineId");
          if (!(await mine(c, c.req.param("id"))).some((row) => row.id === id))
            throw new DeliveryNotFoundError("No such routine.");
          await asRefusal(
            routineStore.update(c.var.actor.id, id, { maxMinutes }),
          );
          return c.json({ maxMinutes });
        },
      );
      /*
       * Whether every firing starts from nothing. A routine that continues its conversation reads
       * every earlier firing again, so one that fires hourly outgrows its model within days and
       * then fails every time; a token that made such a routine has to be able to put that right.
       */
      routes.put(
        "/conversations/:id/routines/:routineId/fresh-context",
        async (c) => {
          const { freshContext } = z
            .strictObject({ freshContext: z.boolean() })
            .parse(await c.req.json());
          const id = c.req.param("routineId");
          if (!(await mine(c, c.req.param("id"))).some((row) => row.id === id))
            throw new DeliveryNotFoundError("No such routine.");
          await asRefusal(
            routineStore.update(c.var.actor.id, id, { freshContext }),
          );
          return c.json({ freshContext });
        },
      );
      routes.delete("/conversations/:id/routines/:routineId", async (c) => {
        const id = c.req.param("routineId");
        if (!(await mine(c, c.req.param("id"))).some((row) => row.id === id))
          throw new DeliveryNotFoundError("No such routine.");
        await asRefusal(routineStore.remove(c.var.actor.id, id));
        return c.body(null, 204);
      });
    }
  }
  routes.get("/", async (c) =>
    c.json({
      bindings: await deps.store.listBindings(c.var.actor.id),
      devices: (await deps.store.devices(c.var.actor.id)).map(
        ({ token: _token, ...device }) => device,
      ),
      deliveries: await deps.store.history(c.var.actor.id),
      available: {
        slack: Boolean(deps.slack),
        teams: Boolean(deps.slack),
        sms: Boolean(deps.twilio),
        push: Boolean(deps.pushProjectId),
      },
    }),
  );
  routes.delete("/bindings/:id", async (c) => {
    await deps.store.removeBinding(c.var.actor.id, c.req.param("id"));
    return c.body(null, 204);
  });
  /**
   * Link a Slack or Teams identity through OpenTag. The one-time code is the challenge id; the person
   * sends `link <code>` to the OpenTag app, and OpenTag's authenticated sender becomes the binding.
   * `/slack/start` is kept as the Slack spelling of the same call.
   */
  const startChatLink = async (
    c: Context<{ Variables: AppVariables }>,
    fixed?: "slack" | "teams",
  ) => {
    if (!deps.slack)
      throw new DeliveryRefusedError(
        "Slack and Teams are not paired with OpenTag on this deployment.",
      );
    const input = targetSchema
      .extend({ platform: z.enum(["slack", "teams"]).optional() })
      .parse(await c.req.json());
    const platform = fixed ?? input.platform ?? "slack";
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, input);
    const code = await deps.store.challenge(scope, platform, null);
    return c.json({
      platform,
      code,
      command: `link ${code}`,
      expiresInMinutes: 10,
    });
  };
  routes.post("/opentag/start", (c) => startChatLink(c));
  routes.post("/slack/start", (c) => startChatLink(c, "slack"));
  routes.post("/teams/start", (c) => startChatLink(c, "teams"));
  routes.post("/sms/start", async (c) => {
    if (!deps.twilio)
      throw new DeliveryRefusedError(
        "SMS is not configured on this deployment.",
      );
    const target = targetSchema
      .extend({ phone: z.string().regex(/^\+[1-9]\d{7,14}$/) })
      .parse(await c.req.json());
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, target);
    await deps.twilio.startVerification(target.phone);
    return c.json({
      challengeId: await deps.store.challenge(scope, "sms", target.phone),
    });
  });
  routes.post("/sms/confirm", async (c) => {
    if (!deps.twilio)
      throw new DeliveryRefusedError(
        "SMS is not configured on this deployment.",
      );
    const input = z
      .strictObject({
        challengeId: z.string().uuid(),
        code: z.string().regex(/^\d{4,10}$/),
      })
      .parse(await c.req.json());
    const challenge = await deps.store.readChallenge(
      input.challengeId,
      c.var.actor.id,
    );
    if (challenge?.transport !== "sms" || !challenge.address)
      throw new DeliveryRefusedError(
        "This phone verification expired or was already used.",
      );
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, challenge);
    if (scope.threadId !== challenge.threadId)
      throw new DeliveryRefusedError(
        "The conversation changed. Start verification again.",
      );
    if (!(await deps.twilio.checkVerification(challenge.address, input.code)))
      throw new DeliveryRefusedError("The verification code was not approved.");
    if (!(await deps.store.consumeChallenge(challenge.id, c.var.actor.id)))
      throw new DeliveryRefusedError(
        "This phone verification was already used.",
      );
    return c.json(
      {
        binding: await deps.store.bind({
          ...scope,
          transport: "sms",
          identity: challenge.address,
          realm: deps.twilio.config.accountSid,
          address: challenge.address,
        }),
      },
      201,
    );
  });
  routes.post("/devices", async (c) => {
    if (!deps.pushProjectId)
      throw new DeliveryRefusedError(
        "Native push is not configured on this deployment.",
      );
    const input = z
      .strictObject({
        id: z.string().uuid(),
        token: z.string().regex(/^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/),
        projectId: z.string().uuid(),
        platform: z.enum(["ios", "android"]),
      })
      .parse(await c.req.json());
    if (input.projectId !== deps.pushProjectId)
      throw new DeliveryRefusedError(
        "This device belongs to another push project.",
      );
    const device = await deps.store.registerDevice({
      ...input,
      ownerUserId: c.var.actor.id,
    });
    return c.json(
      { device: { id: device?.id, enabled: device?.enabled } },
      201,
    );
  });
  routes.delete("/devices/:id", async (c) => {
    await deps.store.removeDevice(c.var.actor.id, c.req.param("id"));
    return c.body(null, 204);
  });
  routes.get("/conversations", async (c) => {
    const page = await deps.listConversations(
      c.var.actor.id,
      c.req.query("cursor"),
    );
    const grant = c.var.apiToken;
    return c.json({
      // A token sees only the conversations one of its Bots is in.
      conversations: grant
        ? page.channels.filter((channel) => {
            const ids = (channel as { agentIds?: unknown }).agentIds;
            return (
              Array.isArray(ids) &&
              ids.some((id) => grant.agentIds.includes(id))
            );
          })
        : page.channels,
      nextCursor: page.nextCursor,
    });
  });
  const deleteConversation = deps.deleteConversation;
  if (deleteConversation)
    routes.delete("/conversations/:id", async (c) => {
      const deleted = await deleteConversation(
        c.var.actor.id,
        c.req.param("id"),
        c.var.apiToken?.agentIds,
      );
      // One the token's Bots are not in is answered as one that is not there.
      if (!deleted) throw new DeliveryNotFoundError("No such conversation.");
      return c.body(null, 204);
    });
  routes.get("/conversations/:id/history", async (c) => {
    const agentId = z.string().min(1).parse(c.req.query("agentId"));
    if (!reaches(c, agentId)) return c.json({ error: OTHER_BOT }, 403);
    const scope = await ownedScope(deps.scopeFor, c.var.actor.id, {
      channelId: c.req.param("id"),
      agentId,
    });
    return c.json({ history: await deps.history(scope) });
  });
  /** A message this request may ask about: the person's own, in this conversation, to a Bot it reaches. */
  const sentMessage = async (
    c: Context<{ Variables: ApiTokenVariables }>,
    channelId: string,
    messageId: string,
  ) => {
    const row = await deps.store.inbox(messageId);
    return row &&
      row.ownerUserId === c.var.actor.id &&
      row.channelId === channelId &&
      reaches(c, row.agentId)
      ? row
      : null;
  };
  const messageState = (row: SentMessage) => ({
    id: row.id,
    agentId: row.agentId,
    state: row.state,
    error: row.error,
    // What the Bot is doing, while it is doing it. The reply itself is read from the history.
    ...(row.state === "running" && row.progress
      ? { progress: row.progress }
      : {}),
  });
  /** Where a message sent below has got to: `sent` once the Bot has replied, `failed` with why. */
  routes.get("/conversations/:id/messages/:messageId", async (c) => {
    const row = await sentMessage(
      c,
      c.req.param("id"),
      c.req.param("messageId"),
    );
    if (!row) throw new DeliveryNotFoundError("No such message.");
    return c.json(messageState(row));
  });
  /**
   * The same answer as the route above, sent again each time it changes, until the turn is over.
   *
   * Server-sent events named `state`, each carrying the whole answer, so one that is missed costs
   * nothing: the next says everything. The stream ends after the first state that is neither
   * `queued` nor `running`, and the reply is then read from the history, as it is after polling.
   * A stream that ends before that (a long turn, a dropped connection) is opened again.
   */
  routes.get("/conversations/:id/messages/:messageId/events", async (c) => {
    const channelId = c.req.param("id");
    const messageId = c.req.param("messageId");
    const first = await sentMessage(c, channelId, messageId);
    if (!first) throw new DeliveryNotFoundError("No such message.");
    return streamSSE(c, async (stream) => {
      // A change heard while the row is being read must not be slept through.
      let heard = false;
      let wake: (() => void) | undefined;
      const nudge = () => {
        heard = true;
        wake?.();
      };
      const unwatch = deps.watchMessage?.(messageId, nudge);
      stream.onAbort(nudge);
      const pollMs = unwatch ? EVENTS_WATCHED_POLL_MS : EVENTS_POLL_MS;
      const closeAt = Date.now() + EVENTS_MAX_MS;
      let last = "";
      let wroteAt = 0;
      try {
        for (
          let row: SentMessage | null = first;
          row && !stream.aborted;
          row = await sentMessage(c, channelId, messageId)
        ) {
          const data = JSON.stringify(messageState(row));
          if (data !== last) {
            last = data;
            wroteAt = Date.now();
            await stream.writeSSE({ event: "state", data });
          } else if (Date.now() - wroteAt >= EVENTS_BEAT_MS) {
            // A comment, which a client ignores: the server closes a response that says nothing.
            wroteAt = Date.now();
            await stream.write(": waiting\n\n");
          }
          if (
            (row.state !== "queued" && row.state !== "running") ||
            Date.now() >= closeAt
          )
            break;
          if (!heard) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await new Promise<void>((resolve) => {
              wake = resolve;
              timer = setTimeout(resolve, pollMs);
            });
            clearTimeout(timer);
            wake = undefined;
          }
          heard = false;
        }
      } finally {
        unwatch?.();
      }
    });
  });
  routes.post("/conversations/:id/messages", async (c) => {
    const input = z
      .strictObject({
        agentId: z.string().min(1),
        text: z.string().trim().min(1).max(16_000),
        externalId: z.string().uuid().default(randomUUID),
      })
      .parse(await c.req.json());
    if (!reaches(c, input.agentId)) return c.json({ error: OTHER_BOT }, 403);
    const scope = await stage("scope", () =>
      ownedScope(deps.scopeFor, c.var.actor.id, {
        channelId: c.req.param("id"),
        agentId: input.agentId,
      }),
    );
    return c.json(
      await stage("receive", () =>
        deps.router.receiveNative(scope, input.text, input.externalId),
      ),
      202,
    );
  });
  return routes;
}
export function createDeliveryWebhookRoutes(deps: {
  router: Pick<DeliveryRouter, "receive" | "converse" | "notify" | "smsOptOut">;
  store: Pick<
    DeliveryStore,
    | "readChallenge"
    | "consumeChallenge"
    | "bind"
    | "updateSmsStatus"
    | "findBinding"
    | "botIdentity"
  >;
  scopeFor: DeliveryScopeResolver;
  /** The OpenTag pairing. Named `slack` for the existing assembly; it serves Slack and Teams. */
  slack?: OpenTagTransport;
  twilio?: TwilioTransport;
  /** Lets a Slack/Teams card decide an approval and a chat reply answer a Bot's question. */
  approvals?: PairedApprovals;
  /** Test seam; production uses the responsibilities lane's `ingestSlackEvent`. */
  ingestSlack?: OpenTagAgentDeps["ingestSlack"];
  /** Redeems Principal AI linked-account codes sent to the Slack app in a DM; cancels one posted in a channel. */
  identity?: OpenTagAgentDeps["identity"];
}) {
  const routes = new Hono<{ Variables: AppVariables }>();
  // A paired chat run carries its conversation's history, so it gets a larger envelope.
  const provider = bodyLimit({ maxSize: 256 * 1024 });
  const agentRun = bodyLimit({ maxSize: 4 * 1024 * 1024 });
  routes.use("*", (c, next) =>
    c.req.path.endsWith("/opentag/agent")
      ? agentRun(c, next)
      : provider(c, next),
  );
  errorRoutes(routes);
  if (deps.slack) {
    const opentag = deps.slack;
    routes.post("/opentag/agent", (c) =>
      handleOpenTagRun(
        {
          opentag,
          router: deps.router,
          store: deps.store,
          scopeFor: deps.scopeFor,
          ...(deps.approvals ? { approvals: deps.approvals } : {}),
          ...(deps.ingestSlack ? { ingestSlack: deps.ingestSlack } : {}),
          ...(deps.identity ? { identity: deps.identity } : {}),
        },
        c.req.raw,
      ),
    );
  }
  if (deps.twilio) {
    const twilio = deps.twilio;
    async function signed(request: Request, url: string) {
      if (
        !request.headers
          .get("content-type")
          ?.startsWith("application/x-www-form-urlencoded")
      )
        throw new DeliveryRefusedError("Twilio must send form data.");
      const params = new URLSearchParams(await request.text());
      return verifyTwilioRequest({
        url,
        params,
        token: twilio.config.authToken,
        signature: request.headers.get("x-twilio-signature"),
      })
        ? params
        : null;
    }
    routes.post("/sms", async (c) => {
      const params = await signed(c.req.raw, twilio.config.webhookUrl);
      if (!params) return c.json({ error: "Invalid Twilio signature." }, 401);
      if (
        params.get("AccountSid") !== twilio.config.accountSid ||
        params.get("To") !== twilio.config.from
      )
        return c.json({ error: "Unrecognised Twilio destination." }, 403);
      const from = params.get("From"),
        id = params.get("MessageSid"),
        text = params.get("Body");
      // Twilio answers these keywords itself and blocks sends after STOP, so Principal AI records the
      // state, runs no turn and sends no second reply (Advanced Opt-Out guidance).
      const keyword = smsOptKeyword(params.get("OptOutType"), text);
      if (from && keyword) {
        if (keyword !== "HELP")
          await deps.router.smsOptOut(
            twilio.config.accountSid,
            from,
            keyword === "STOP",
          );
        return c.body("<Response/>", 200, { "content-type": "text/xml" });
      }
      if (from && id && text)
        await deps.router.receive({
          source: "sms",
          realm: twilio.config.accountSid,
          identity: from,
          externalId: id,
          text,
        });
      return c.body("<Response/>", 200, { "content-type": "text/xml" });
    });
    if (twilio.config.statusUrl)
      routes.post("/sms/status", async (c) => {
        const params = await signed(c.req.raw, twilio.config.statusUrl ?? "");
        if (!params) return c.json({ error: "Invalid Twilio signature." }, 401);
        if (params.get("AccountSid") !== twilio.config.accountSid)
          return c.json({ error: "Unrecognised account." }, 403);
        const id = params.get("MessageSid"),
          status = params.get("MessageStatus");
        if (
          id &&
          (status === "delivered" ||
            status === "sent" ||
            status === "failed" ||
            status === "undelivered")
        )
          await deps.store.updateSmsStatus(
            id,
            status === "undelivered" ? "failed" : status,
            params.get("ErrorCode"),
          );
        return c.body(null, 204);
      });
  }
  return routes;
}

/** Deployment secrets come from its environment/vault injection; never return this object to UI. */
export function configuredDeliveryProviders(
  publicBaseUrl: string,
  env: Record<string, string | undefined> = process.env,
) {
  // Provider signatures (Twilio) are computed over the URL the provider was given, which is the
  // public webhook base (a tunnel or ingress), not necessarily the sign-in origin.
  const webhookBase = env.DELIVERY_PUBLIC_URL?.trim() || publicBaseUrl;
  if (!/^https?:\/\//.test(webhookBase))
    throw new Error("DELIVERY_PUBLIC_URL must be an http(s) URL.");
  const base = new URL(webhookBase).origin;
  function configured(names: string[]) {
    if (!names.some((name) => env[name]?.trim())) return null;
    const missing = names.filter((name) => !env[name]?.trim());
    if (missing.length)
      throw new Error(
        `Delivery configuration is incomplete: ${missing.join(", ")}.`,
      );
    return names.map((name) => env[name]?.trim() ?? "");
  }
  const legacySlack = [
    "SLACK_CLIENT_ID",
    "SLACK_CLIENT_SECRET",
    "SLACK_BOT_TOKEN",
    "SLACK_TEAM_ID",
    "SLACK_SIGNING_SECRET",
  ].filter((name) => env[name]?.trim());
  if (legacySlack.length)
    throw new Error(
      `Direct Slack delivery was replaced by the OpenTag pairing. Unset ${legacySlack.join(", ")} and set OPENTAG_SHARED_SECRET (and OPENTAG_URL for proactive messages).`,
    );
  const opentagSecret = env.OPENTAG_SHARED_SECRET?.trim();
  const opentagUrl = env.OPENTAG_URL?.trim();
  const opentagIcon = env.OPENTAG_BOT_ICON_URL_TEMPLATE?.trim();
  if ((opentagUrl || opentagIcon) && !opentagSecret)
    throw new Error(
      "Delivery configuration is incomplete: OPENTAG_SHARED_SECRET.",
    );
  if (opentagSecret && opentagSecret.length < 32)
    throw new Error("OPENTAG_SHARED_SECRET must be at least 32 characters.");
  if (opentagUrl && !/^https?:\/\//.test(opentagUrl))
    throw new Error("OPENTAG_URL must be an http(s) URL.");
  if (opentagIcon && !opentagIcon.startsWith("https://"))
    throw new Error("OPENTAG_BOT_ICON_URL_TEMPLATE must be an https URL.");
  const opentag = opentagSecret
    ? createOpenTagTransport({
        secret: opentagSecret,
        ...(opentagUrl ? { url: opentagUrl } : {}),
        ...(opentagIcon ? { iconUrlTemplate: opentagIcon } : {}),
      })
    : undefined;
  const smsValues = configured([
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "TWILIO_VERIFY_SERVICE_SID",
    "TWILIO_FROM_NUMBER",
  ]);
  const pushProjectId = env.EXPO_PROJECT_ID?.trim();
  if (pushProjectId && !z.uuid().safeParse(pushProjectId).success)
    throw new Error(
      "EXPO_PROJECT_ID must be the native app's EAS project UUID.",
    );
  return {
    // Slack and Teams share the OpenTag pairing: inbound turns, cards and proactive delivery.
    slack: opentag,
    teams: opentag,
    sms: smsValues
      ? createTwilioTransport({
          accountSid: smsValues[0] ?? "",
          authToken: smsValues[1] ?? "",
          verifyServiceSid: smsValues[2] ?? "",
          from: smsValues[3] ?? "",
          webhookUrl: `${base}/api/delivery/webhooks/sms`,
          statusUrl: `${base}/api/delivery/webhooks/sms/status`,
        })
      : undefined,
    push: pushProjectId
      ? createExpoPushTransport({
          projectId: pushProjectId,
          accessToken: env.EXPO_ACCESS_TOKEN,
        })
      : undefined,
    pushProjectId,
  };
}
