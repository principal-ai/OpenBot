/**
 * The tools of the Bot chat MCP, defined once for both ways of serving it: the stdio script a person
 * runs on their own machine, and the hosted `/mcp` that Claude connects to by address.
 *
 * Each tool is a zod input, a description written for the calling model, and a function over the Bot
 * chat client. Nothing here decides what a token may do. That is the delivery routes' job, so a
 * tool added here cannot widen a token.
 */
import { z } from "zod";
import { BOT_MODEL_MAX } from "../agents/bot-model";
import {
  BOT_INSTRUCTIONS_MAX,
  ROLE_DESCRIPTION_MAX,
} from "../agents/profile-types";
import { ROUTINE_MAX_MINUTES } from "../routines/limits";
import type { createBotChat } from "./bot-chat";

export type BotChat = ReturnType<typeof createBotChat>;

export type McpTool = {
  name: string;
  /** The name a person reads in the list of what a connector can do. */
  title: string;
  description: string;
  input: z.ZodObject;
  readOnly?: boolean;
  destructive?: boolean;
  run(chat: BotChat, args: never): Promise<unknown>;
};

const conversation = z
  .string()
  .describe("A conversation id, from list_conversations or send_message.");
const bot = z.string().describe("The Bot's id.");
const maxMinutes = z.number().int().min(1).max(ROUTINE_MAX_MINUTES);
const needsKey = z
  .boolean()
  .optional()
  .describe(
    "True when the server answers only to a key or token. The person is asked for it on the card. The key is never sent here.",
  );
/** Servers as a proposal keeps them: the proposer's `needs_key` under the name the card reads. */
const keyed = (
  servers:
    | { title: string; url: string; tools?: string[]; needs_key?: boolean }[]
    | undefined,
) =>
  servers?.map(({ needs_key, ...server }) =>
    needs_key ? { ...server, needsKey: true } : server,
  );

/**
 * `maxWait` is the longest a send may wait for a reply. The hosted server keeps it under the 100
 * seconds a request may last behind Cloudflare, and says so, so a slow Bot is read later with
 * message_status instead of being cut off.
 */
export function botChatTools(
  limits: { defaultWait: number; maxWait: number } = {
    defaultWait: 120,
    maxWait: 600,
  },
): McpTool[] {
  const tool = <S extends z.ZodObject>(
    definition: Omit<McpTool, "input" | "run"> & {
      input: S;
      run(chat: BotChat, args: z.infer<S>): Promise<unknown>;
    },
  ): McpTool => definition as unknown as McpTool;
  return [
    tool({
      name: "list_conversations",
      title: "List conversations",
      description:
        "List the conversations this token can reach, newest first, optionally only those with one Bot.",
      input: z.object({ bot: bot.optional() }),
      readOnly: true,
      run: (chat, { bot }) => chat.listConversations(bot),
    }),
    tool({
      name: "read_conversation",
      title: "Read a conversation",
      description: "Read the latest messages of a conversation with a Bot.",
      input: z.object({
        conversation,
        bot,
        last: z.number().int().min(1).max(200).default(20),
      }),
      readOnly: true,
      run: (chat, { conversation, bot, last }) =>
        chat.readConversation(conversation, bot, last),
    }),
    tool({
      name: "send_message",
      title: "Send a message to a Bot",
      description: `Send a message to a Bot and wait for its reply. Leave out \`conversation\` to start a new one. The Bot acts as the token's owner. It waits up to ${limits.maxWait} seconds. If the Bot is still working when the wait ends, the result says so and message_status gets the reply later.`,
      input: z.object({
        bot,
        text: z.string().min(1).max(16_000),
        conversation: conversation.optional(),
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(limits.maxWait)
          .default(limits.defaultWait),
      }),
      run: (chat, { bot, text, conversation, wait_seconds }) =>
        chat.sendMessage({
          bot,
          text,
          conversation,
          waitSeconds: wait_seconds,
        }),
    }),
    tool({
      name: "message_status",
      title: "Check on a reply",
      description:
        "Where a message sent with send_message has got to, with the Bot's reply once it has one.",
      input: z.object({
        conversation,
        bot,
        message: z.string().describe("The message id send_message returned."),
      }),
      readOnly: true,
      run: (chat, { conversation, bot, message }) =>
        chat.messageStatus(conversation, bot, message),
    }),
    tool({
      name: "create_routine",
      title: "Create a routine",
      description:
        "Set up a routine: the Bot does `instruction` on a schedule, as the token's owner, and reports in a conversation. `cron` is five fields (minute hour day month weekday); the shortest interval Principal AI allows is 15 minutes. Leave out `conversation` to start a new one for it. The routine is real and runs on its own until switched off.",
      input: z.object({
        bot,
        cron: z.string().describe('Five-field cron, e.g. "*/15 * * * *".'),
        instruction: z
          .string()
          .min(1)
          .describe("What the Bot does each time it runs."),
        title: z.string().optional(),
        timezone: z.string().optional().describe("IANA zone; UTC if omitted."),
        conversation: conversation.optional(),
        max_minutes: maxMinutes
          .optional()
          .describe(
            "How many minutes one run may take before it is stopped. Omit it for the default of 5. Raise it for work that is long on purpose.",
          ),
        fresh_context: z
          .boolean()
          .optional()
          .describe(
            "True starts every run from nothing, without the conversation so far; the reply is still posted there. Use it when the instruction holds everything the work needs: a routine that continues its conversation reads every earlier run again, and one that runs often outgrows its model.",
          ),
      }),
      run: (chat, { max_minutes, fresh_context, ...args }) =>
        chat.createRoutine({
          ...args,
          maxMinutes: max_minutes,
          freshContext: fresh_context,
        }),
    }),
    tool({
      name: "list_routines",
      title: "List routines",
      description:
        "List the routines this token's Bots have in one conversation, with when each runs next and how its last run went.",
      input: z.object({ conversation }),
      readOnly: true,
      run: (chat, { conversation }) => chat.listRoutines(conversation),
    }),
    tool({
      name: "set_routine_enabled",
      title: "Turn a routine on or off",
      description: "Switch a routine on or off.",
      input: z.object({
        conversation,
        routine: z.string().describe("A routine id from list_routines."),
        enabled: z.boolean(),
      }),
      run: (chat, { conversation, routine, enabled }) =>
        chat.setRoutineEnabled(conversation, routine, enabled),
    }),
    tool({
      name: "set_routine_time_limit",
      title: "Set how long a routine may run",
      description:
        "Set how many minutes one run of a routine may take before it is stopped. The default is 5; a run that is cut off reports that it was stopped after that long. list_routines gives each routine's limit as maxMinutes.",
      input: z.object({
        conversation,
        routine: z.string().describe("A routine id from list_routines."),
        max_minutes: maxMinutes
          .nullable()
          .describe("Minutes, 1 to 30. Null puts the default of 5 back."),
      }),
      run: (chat, { conversation, routine, max_minutes }) =>
        chat.setRoutineTimeLimit(conversation, routine, max_minutes),
    }),
    tool({
      name: "set_routine_fresh_context",
      title: "Set whether a routine starts fresh",
      description:
        "Set whether every run of a routine starts from nothing, without the conversation so far. A routine that continues its conversation reads every earlier run again, so one that runs often ends up failing because the conversation is too long for the model; turning this on stops that. list_routines gives each routine's setting as freshContext.",
      input: z.object({
        conversation,
        routine: z.string().describe("A routine id from list_routines."),
        fresh_context: z.boolean(),
      }),
      run: (chat, { conversation, routine, fresh_context }) =>
        chat.setRoutineFreshContext(conversation, routine, fresh_context),
    }),
    tool({
      name: "delete_routine",
      title: "Delete a routine",
      description: "Delete a routine and its run history.",
      input: z.object({
        conversation,
        routine: z.string().describe("A routine id from list_routines."),
      }),
      destructive: true,
      run: (chat, { conversation, routine }) =>
        chat.deleteRoutine(conversation, routine),
    }),
    tool({
      name: "read_bot",
      title: "Read a Bot",
      description:
        "What a Bot this token reaches is told and may use: its name, what it does, its instructions, each MCP server it uses with that server's address and the tools it may call, the model it runs on with the ones it may be given, under isolated whether it was given a computer of its own, and under browser whether it is given the browser on its computer. Read it before propose_bot_instructions, which replaces the instructions whole, before propose_bot_tools, which needs the server's address exactly as given here, and before propose_bot_model, which needs a model id from here. Needs a token made with 'can propose'.",
      input: z.object({ bot }),
      readOnly: true,
      run: (chat, { bot }) => chat.readBot(bot),
    }),
    tool({
      name: "propose_bot",
      title: "Propose a new Bot",
      description:
        "Ask the token's person to create a Bot. Nothing is created until they approve it in Principal AI, where they can edit the instructions first. It arrives private, with no computer or address; propose_bot_audience asks to publish it afterwards. List the MCP servers it needs in servers: the person sees them on the card, and they are added and given to the Bot only when they approve. No credential can be sent: for a server that answers only to a key, set needs_key and the person types the key on the card. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        name: z.string().min(1).max(80),
        title: z.string().max(120).optional().describe("A short subtitle."),
        description: z
          .string()
          .min(1)
          .max(ROLE_DESCRIPTION_MAX)
          .optional()
          .describe(
            `What the Bot does, in a sentence or two. People see it on the Bot's page, and it decides which messages are sent to the Bot. At most ${ROLE_DESCRIPTION_MAX} characters. Needed when instructions is longer than that; without it, instructions is also what people see.`,
          ),
        instructions: z
          .string()
          .min(1)
          .max(BOT_INSTRUCTIONS_MAX)
          .describe(
            `What the Bot does and how, written as directions to it. At most ${BOT_INSTRUCTIONS_MAX} characters. Only the Bot and the person who manages it read these when description is given.`,
          ),
        servers: z
          .array(
            z.object({
              title: z.string().min(1).max(80),
              url: z.string().describe("The server's https address."),
              tools: z
                .array(z.string().min(1).max(100))
                .max(20)
                .optional()
                .describe(
                  "Names of the server's tools the Bot may use, for example search_trails. Read the server's tool list first. Without names the server is added and the person chooses the actions themselves.",
                ),
              needs_key: needsKey,
            }),
          )
          .max(3)
          .optional()
          .describe(
            "MCP servers the Bot needs. The person sees them on the approval card; they are added and given to the Bot only when they approve.",
          ),
      }),
      run: async (
        chat,
        { name, title, description, instructions, servers },
      ) => {
        // With no description the one text is both, which only what people see is short enough for.
        if (!description && instructions.trim().length > ROLE_DESCRIPTION_MAX)
          throw new Error(
            `Instructions longer than ${ROLE_DESCRIPTION_MAX} characters need a description: what the Bot does, in a sentence or two.`,
          );
        return chat.propose({
          kind: "bot",
          payload: description
            ? {
                name,
                title,
                roleDescription: description,
                instructions,
                servers: keyed(servers),
              }
            : {
                name,
                title,
                roleDescription: instructions,
                servers: keyed(servers),
              },
        });
      },
    }),
    tool({
      name: "propose_mcp_server",
      title: "Propose adding a server",
      description:
        "Ask the token's person to add an MCP server by its address. Nothing is added until they approve it in Principal AI. https addresses only, and no credential can be sent: for a server that answers only to a key, set needs_key and the person types the key on the card. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        title: z.string().min(1).max(80),
        url: z.string().describe("The server's https address."),
        needs_key: needsKey,
      }),
      run: (chat, { title, url, needs_key }) =>
        chat.propose({
          kind: "mcp_server",
          payload: { title, url, ...(needs_key ? { needsKey: true } : {}) },
        }),
    }),
    tool({
      name: "propose_bot_instructions",
      title: "Propose new instructions for a Bot",
      description:
        "Ask the token's person to replace the instructions of a Bot this token reaches. Send the whole new text, not a change to it. Nothing changes until they approve it in Principal AI, where they see the Bot's current instructions beside yours. Only the instructions change: not the Bot's name, who sees it (propose_bot_audience), or what it may use (propose_bot_tools). Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        bot,
        instructions: z
          .string()
          .min(1)
          .max(BOT_INSTRUCTIONS_MAX)
          .describe(
            `The Bot's complete new instructions. At most ${BOT_INSTRUCTIONS_MAX} characters.`,
          ),
      }),
      run: (chat, { bot, instructions }) =>
        chat.propose({
          kind: "bot_edit",
          payload: { agentId: bot, instructions },
        }),
    }),
    tool({
      name: "propose_bot_tools",
      title: "Propose more tools for a Bot",
      description:
        "Ask the token's person to let a Bot this token reaches use more tools of an MCP server they have already added, for example one the server gained since the Bot was set up. Name the server by its address and the tools by name; read the server's tool list first. Nothing changes until they approve it in Principal AI, where they see each tool named. It only turns tools on: it takes none away, adds no server and sends no credential. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        bot,
        server: z
          .string()
          .describe(
            "The https address of an MCP server the person has already added.",
          ),
        tools: z
          .array(z.string().min(1).max(100))
          .min(1)
          .max(20)
          .describe(
            "Names of the server's tools the Bot should be able to use, for example about_repository.",
          ),
      }),
      run: (chat, { bot, server, tools }) =>
        chat.propose({
          kind: "bot_tools",
          payload: { agentId: bot, url: server, tools },
        }),
    }),
    tool({
      name: "set_bot_model",
      title: "Set a Bot's model",
      description:
        "Change the model a Bot this token reaches runs on when nobody picked one for the conversation. It changes at once: nobody is asked, and the Bot's next run uses it. Read the Bot first: read_bot gives its model now and, under models, the ids it may be set to. Send one of those ids, or default for the deployment's own model. A conversation where somebody picked a model keeps that pick. Only for a Bot that runs on this deployment's model; one that runs elsewhere chooses its own. Needs a token made with 'can propose'. Returns the model it had (was) and the one it has now, so it can be put back.",
      input: z.object({
        bot,
        model: z
          .string()
          .min(1)
          .max(BOT_MODEL_MAX)
          .describe(
            "A model id from read_bot's models, for example claude-haiku-5-5, or default for the deployment's own.",
          ),
      }),
      run: (chat, { bot, model }) =>
        chat.setBotModel(
          bot,
          model.trim().toLowerCase() === "default" ? null : model.trim(),
        ),
    }),
    tool({
      name: "propose_bot_model",
      title: "Propose a model for a Bot",
      description:
        "Ask the token's person to change the model a Bot this token reaches runs on when nobody picked one for the conversation, where their say is wanted first; set_bot_model changes it at once. Read the Bot first: read_bot gives its model now and, under models, the ids it may be set to. Send one of those ids, or default for the deployment's own model. Nothing changes until they approve it in Principal AI, where they see the model it has now beside yours. Only for a Bot that runs on this deployment's model; one that runs elsewhere chooses its own. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        bot,
        model: z
          .string()
          .min(1)
          .max(BOT_MODEL_MAX)
          .describe(
            "A model id from read_bot's models, for example claude-haiku-5-5, or default for the deployment's own.",
          ),
      }),
      run: (chat, { bot, model }) =>
        chat.propose({
          kind: "bot_model",
          payload: {
            agentId: bot,
            model:
              model.trim().toLowerCase() === "default" ? null : model.trim(),
          },
        }),
    }),
    tool({
      name: "propose_bot_isolated",
      title: "Propose a computer of its own for a Bot",
      description:
        "Ask the token's person to give a Bot this token reaches a computer of its own (isolated true), or to put it back on the computer of whoever is using it (isolated false). By default every Bot a person uses runs on that person's one computer, each in its own folder there. An isolated Bot's commands cannot reach their other Bots' files or logins; it costs more to run, and everyone who uses that Bot shares its computer. Its files and logins do not move with it either way. Read the Bot first: read_bot gives isolated as it is now. Nothing changes until they approve it in Principal AI. Refused where this Principal AI cannot give a Bot a computer of its own; an admin can also turn Isolated Bots off for a person, which the card tells them. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        bot,
        isolated: z
          .boolean()
          .describe(
            "true for a computer of its own; false for the computer of whoever is using it.",
          ),
      }),
      run: (chat, { bot, isolated }) =>
        chat.propose({
          kind: "bot_isolated",
          payload: { agentId: bot, isolated },
        }),
    }),
    tool({
      name: "propose_bot_browser",
      title: "Propose taking or giving a Bot its browser",
      description:
        "Ask the token's person to take the browser away from a Bot this token reaches (browser false), or to give it back (browser true). Every Bot's computer has a browser, a folder and a shell. Without the browser the Bot is no longer offered a web page to open, read or act on, and a call to open or act on one is refused; its files and its shell stay, so it can still fetch a page's text with a command. Use it for a Bot that only reads code and runs commands. Read the Bot first: read_bot gives browser as it is now. Nothing changes until they approve it in Principal AI. A run already under way keeps the tools it started with. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        bot,
        browser: z
          .boolean()
          .describe("false to take the browser away; true to give it back."),
      }),
      run: (chat, { bot, browser }) =>
        chat.propose({
          kind: "bot_browser",
          payload: { agentId: bot, browser },
        }),
    }),
    tool({
      name: "propose_bot_delete",
      title: "Propose deleting a Bot",
      description:
        "Ask the token's person to delete a Bot this token reaches. Nothing is deleted until they approve it in Principal AI, where they see the Bot named and are told it cannot be undone. Deleting removes the Bot for everyone who uses it; conversations with it stay readable. Use it for a Bot that is no longer wanted, never to change one: propose_bot_instructions, propose_bot_tools, propose_bot_model, propose_bot_isolated and propose_bot_browser change a Bot and keep it. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({ bot }),
      run: (chat, { bot }) =>
        chat.propose({ kind: "bot_delete", payload: { agentId: bot } }),
    }),
    tool({
      name: "propose_bot_audience",
      title: "Propose who a Bot is published to",
      description:
        "Ask the token's person to publish a Bot this token reaches: to the whole team, or to named people and groups. It replaces whoever the Bot is published to now. Nothing changes until they approve it in Principal AI, where they see every name. Each person's conversations with a published Bot are private to them. A Bot that uses a shared account of an app lets everyone it is published to use that account through it, which an admin's approval settles and anybody else's waits on an admin for. It cannot unpublish. Needs a token made with 'can propose'. Returns a proposal and review_url, the page where the person answers it: open it for them or give them the link. Check with proposal_status.",
      input: z.object({
        bot,
        audience: z
          .enum(["team", "people"])
          .describe(
            "team for everyone on Principal AI here; people for only the emails and groups named.",
          ),
        emails: z
          .array(z.email().max(320))
          .max(50)
          .optional()
          .describe(
            "With audience people: the email addresses of the people to publish to.",
          ),
        groups: z
          .array(z.string().min(1).max(200))
          .max(20)
          .optional()
          .describe("With audience people: names of groups to publish to."),
      }),
      run: (chat, { bot, audience, emails, groups }) => {
        if (audience === "team") {
          if (emails?.length || groups?.length)
            throw new Error(
              "Emails and groups go with audience people. Leave them out to publish to the whole team.",
            );
          return chat.propose({
            kind: "bot_audience",
            payload: { agentId: bot, audience },
          });
        }
        if (!emails?.length && !groups?.length)
          throw new Error("Name at least one person or group.");
        return chat.propose({
          kind: "bot_audience",
          payload: {
            agentId: bot,
            audience,
            emails: emails ?? [],
            groups: groups ?? [],
          },
        });
      },
    }),
    tool({
      name: "proposal_status",
      title: "Check on a proposal",
      description:
        "Where a proposal stands: pending, approved (with the result, and the Bot's id when one was made), declined, or expired.",
      input: z.object({
        proposal: z.string().describe("The id a propose_ tool returned."),
      }),
      readOnly: true,
      run: (chat, { proposal }) => chat.proposalStatus(proposal),
    }),
  ];
}
