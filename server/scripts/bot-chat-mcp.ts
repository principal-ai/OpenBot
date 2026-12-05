/**
 * An MCP server, over stdio, for talking to a person's Bots from another agent.
 *
 * It is a thin front on the conversation routes (`/api/delivery/conversations`), called with an API
 * token the person made for the Bots they want reached (delivery/api-tokens.ts). Run it where the
 * calling agent runs, not on the OpenBot server:
 *
 *     OPENBOT_URL=https://openbot.example OPENBOT_TOKEN=obt_... bun server/scripts/bot-chat-mcp.ts
 *
 * The token is read from the environment and is never returned by a tool, so it stays out of the
 * calling agent's conversation.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type HistoryMessage = { id?: string; role?: string; content?: unknown };
type Status = { id: string; state: string; error: string | null };

/** States a sent message does not leave. `accepted` is a turn stopped for the person's decision. */
const SETTLED = new Set(["sent", "delivered", "failed", "accepted"]);

/** A message's words: its text, or the text parts of a message sent in parts. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part === "object" && "text" in part
        ? String((part as { text: unknown }).text)
        : "",
    )
    .filter(Boolean)
    .join("\n");
}

/** What the Bot said after the message with this delivery id, oldest first. */
export function replyTo(messages: HistoryMessage[], messageId: string) {
  const sent = messages.findIndex((m) => m.id === `delivery:${messageId}`);
  // A history that does not carry the id still ends with this turn: everything after the last
  // message from the person.
  const from =
    sent >= 0 ? sent : messages.findLastIndex((m) => m.role === "user");
  return messages
    .slice(from + 1)
    .filter((m) => m.role === "assistant")
    .map((m) => textOf(m.content))
    .filter(Boolean)
    .join("\n\n");
}

export function createBotChat(options: {
  url: string;
  token: string;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}) {
  const wire = options.fetch ?? fetch;
  const sleep =
    options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const now = options.now ?? Date.now;
  const delivery = `${options.url.replace(/\/+$/, "")}/api/delivery`;
  const base = `${delivery}/conversations`;

  async function call<T>(
    path: string,
    body?: unknown,
    method: string = body === undefined ? "GET" : "POST",
    root: string = base,
  ): Promise<T> {
    const response = await wire(`${root}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const said = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(
        `OpenBot answered ${response.status}${said?.error ? `: ${said.error}` : ""}`,
      );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  const at = (id: string) => `/${encodeURIComponent(id)}`;

  async function history(conversation: string, bot: string) {
    const { history: found } = await call<{
      history: HistoryMessage[] | { messages: HistoryMessage[] };
    }>(`${at(conversation)}/history?agentId=${encodeURIComponent(bot)}`);
    return Array.isArray(found) ? found : found.messages;
  }

  /** Where a sent message has got to, with the Bot's reply once there is one. */
  async function outcome(conversation: string, bot: string, message: string) {
    const status = await call<Status>(
      `${at(conversation)}/messages${at(message)}`,
    );
    const base = { conversation, bot, message, state: status.state };
    if (status.state === "failed") return { ...base, error: status.error };
    if (status.state === "accepted")
      return {
        ...base,
        note: "The Bot stopped for its person's decision (an approval or a question). It continues once they answer in OpenBot.",
      };
    if (SETTLED.has(status.state))
      return {
        ...base,
        reply: replyTo(await history(conversation, bot), message),
      };
    return {
      ...base,
      note: "The Bot is still working. Call message_status with these ids to get the reply.",
    };
  }

  return {
    async listConversations(bot?: string) {
      const found: Record<string, unknown>[] = [];
      let cursor: string | null = null;
      do {
        const page: {
          conversations: Record<string, unknown>[];
          nextCursor: string | null;
        } = await call(cursor ? `?cursor=${encodeURIComponent(cursor)}` : "");
        found.push(...page.conversations);
        cursor = page.nextCursor;
      } while (cursor && found.length < 500);
      return found
        .filter(
          (c) =>
            !bot || (Array.isArray(c.agentIds) && c.agentIds.includes(bot)),
        )
        .map((c) => ({
          conversation: c.id,
          name: c.name,
          bots: c.agentIds,
          lastMessage: c.lastMessage,
          lastMessageAt: c.lastMessageAt,
        }));
    },
    async readConversation(conversation: string, bot: string, last: number) {
      return (await history(conversation, bot))
        .map((m) => ({ role: m.role, text: textOf(m.content) }))
        .filter((m) => m.text && (m.role === "user" || m.role === "assistant"))
        .slice(-last);
    },
    async sendMessage(input: {
      bot: string;
      text: string;
      conversation?: string;
      waitSeconds: number;
    }) {
      const conversation =
        input.conversation ??
        (
          await call<{ conversation: { id: string } }>("", {
            agentId: input.bot,
          })
        ).conversation.id;
      const sent = await call<{ queued: boolean; id?: string }>(
        `${at(conversation)}/messages`,
        { agentId: input.bot, text: input.text },
      );
      if (!sent.id) throw new Error("OpenBot did not take the message.");
      const until = now() + input.waitSeconds * 1000;
      for (;;) {
        const result = await outcome(conversation, input.bot, sent.id);
        if (SETTLED.has(result.state) || now() >= until) return result;
        await sleep(2000);
      }
    },
    messageStatus: outcome,
    /**
     * Routines post into a conversation. With none given, a new one is started for the Bot, so a
     * routine made from here has somewhere of its own to report.
     */
    async createRoutine(input: {
      bot: string;
      cron: string;
      instruction: string;
      title?: string;
      timezone?: string;
      conversation?: string;
    }) {
      const conversation =
        input.conversation ??
        (
          await call<{ conversation: { id: string } }>("", {
            agentId: input.bot,
          })
        ).conversation.id;
      const { routine } = await call<{ routine: Record<string, unknown> }>(
        `${at(conversation)}/routines`,
        {
          agentId: input.bot,
          cron: input.cron,
          instruction: input.instruction,
          ...(input.title ? { title: input.title } : {}),
          ...(input.timezone ? { timezone: input.timezone } : {}),
        },
      );
      return { conversation, routine };
    },
    async listRoutines(conversation: string) {
      return (
        await call<{ routines: unknown[] }>(`${at(conversation)}/routines`)
      ).routines;
    },
    async setRoutineEnabled(
      conversation: string,
      routine: string,
      enabled: boolean,
    ) {
      return call(
        `${at(conversation)}/routines${at(routine)}/enabled`,
        { enabled },
        "PUT",
      );
    },
    /**
     * Asks the token's person to create something. Nothing is made until they answer in OpenBot,
     * which is why this returns a proposal to check on and not a Bot.
     */
    async propose(
      input:
        | {
            kind: "bot";
            payload: {
              name: string;
              title?: string;
              roleDescription: string;
              skills?: string[];
            };
          }
        | { kind: "mcp_server"; payload: { title: string; url: string } },
    ) {
      const { proposal } = await call<{ proposal: Record<string, unknown> }>(
        "",
        input,
        "POST",
        `${delivery}/proposals`,
      );
      return {
        ...proposal,
        note: "Waiting for the person. They answer in OpenBot under Settings, API tokens. Check with proposal_status.",
      };
    },
    async proposalStatus(id: string) {
      return (
        await call<{ proposal: Record<string, unknown> }>(
          `/${encodeURIComponent(id)}`,
          undefined,
          "GET",
          `${delivery}/proposals`,
        )
      ).proposal;
    },
    async deleteRoutine(conversation: string, routine: string) {
      await call(
        `${at(conversation)}/routines${at(routine)}`,
        undefined,
        "DELETE",
      );
      return { deleted: routine };
    },
  };
}

function serve(chat: ReturnType<typeof createBotChat>) {
  const server = new McpServer({ name: "openbot-bot-chat", version: "1.0.0" });
  const answer = async (work: Promise<unknown>) => {
    try {
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(await work, null, 2) },
        ],
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  };
  const conversation = z
    .string()
    .describe("A conversation id, from list_conversations or send_message.");
  const bot = z.string().describe("The Bot's id.");

  server.registerTool(
    "list_conversations",
    {
      description:
        "List the conversations this token can reach, newest first, optionally only those with one Bot.",
      inputSchema: z.object({ bot: bot.optional() }),
      annotations: { readOnlyHint: true },
    },
    ({ bot }) => answer(chat.listConversations(bot)),
  );
  server.registerTool(
    "read_conversation",
    {
      description: "Read the latest messages of a conversation with a Bot.",
      inputSchema: z.object({
        conversation,
        bot,
        last: z.number().int().min(1).max(200).default(20),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ conversation, bot, last }) =>
      answer(chat.readConversation(conversation, bot, last)),
  );
  server.registerTool(
    "send_message",
    {
      description:
        "Send a message to a Bot and wait for its reply. Leave out `conversation` to start a new one. The Bot acts as the token's owner. If the Bot is still working when the wait ends, the result says so and message_status gets the reply later.",
      inputSchema: z.object({
        bot,
        text: z.string().min(1).max(16_000),
        conversation: conversation.optional(),
        wait_seconds: z.number().int().min(0).max(600).default(120),
      }),
    },
    ({ bot, text, conversation, wait_seconds }) =>
      answer(
        chat.sendMessage({
          bot,
          text,
          conversation,
          waitSeconds: wait_seconds,
        }),
      ),
  );
  server.registerTool(
    "message_status",
    {
      description:
        "Where a message sent with send_message has got to, with the Bot's reply once it has one.",
      inputSchema: z.object({
        conversation,
        bot,
        message: z.string().describe("The message id send_message returned."),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ conversation, bot, message }) =>
      answer(chat.messageStatus(conversation, bot, message)),
  );
  server.registerTool(
    "create_routine",
    {
      description:
        "Set up a routine: the Bot does `instruction` on a schedule, as the token's owner, and reports in a conversation. `cron` is five fields (minute hour day month weekday); the shortest interval OpenBot allows is 15 minutes. Leave out `conversation` to start a new one for it. The routine is real and runs on its own until switched off.",
      inputSchema: z.object({
        bot,
        cron: z.string().describe('Five-field cron, e.g. "*/15 * * * *".'),
        instruction: z
          .string()
          .min(1)
          .describe("What the Bot does each time it runs."),
        title: z.string().optional(),
        timezone: z.string().optional().describe("IANA zone; UTC if omitted."),
        conversation: conversation.optional(),
      }),
    },
    (input) => answer(chat.createRoutine(input)),
  );
  server.registerTool(
    "list_routines",
    {
      description:
        "List the routines this token's Bots have in one conversation, with when each runs next and how its last run went.",
      inputSchema: z.object({ conversation }),
      annotations: { readOnlyHint: true },
    },
    ({ conversation }) => answer(chat.listRoutines(conversation)),
  );
  server.registerTool(
    "set_routine_enabled",
    {
      description: "Switch a routine on or off.",
      inputSchema: z.object({
        conversation,
        routine: z.string().describe("A routine id from list_routines."),
        enabled: z.boolean(),
      }),
    },
    ({ conversation, routine, enabled }) =>
      answer(chat.setRoutineEnabled(conversation, routine, enabled)),
  );
  server.registerTool(
    "delete_routine",
    {
      description: "Delete a routine and its run history.",
      inputSchema: z.object({
        conversation,
        routine: z.string().describe("A routine id from list_routines."),
      }),
      annotations: { destructiveHint: true },
    },
    ({ conversation, routine }) =>
      answer(chat.deleteRoutine(conversation, routine)),
  );
  server.registerTool(
    "propose_bot",
    {
      description:
        "Ask the token's person to create a Bot. Nothing is created until they approve it in OpenBot, where they can edit the instructions first. It arrives private, with no computer, app or address. Needs a token made with 'can propose'. Returns a proposal; check it with proposal_status.",
      inputSchema: z.object({
        name: z.string().min(1).max(80),
        title: z.string().max(120).optional().describe("A short subtitle."),
        instructions: z
          .string()
          .min(1)
          .max(1000)
          .describe("What the Bot does and how. At most 1000 characters."),
      }),
    },
    ({ name, title, instructions }) =>
      answer(
        chat.propose({
          kind: "bot",
          payload: { name, title, roleDescription: instructions },
        }),
      ),
  );
  server.registerTool(
    "propose_mcp_server",
    {
      description:
        "Ask the token's person to add an MCP server by its address. Nothing is added until they approve it in OpenBot. https addresses only, and no credential can be sent. Needs a token made with 'can propose'.",
      inputSchema: z.object({
        title: z.string().min(1).max(80),
        url: z.string().describe("The server's https address."),
      }),
    },
    ({ title, url }) =>
      answer(chat.propose({ kind: "mcp_server", payload: { title, url } })),
  );
  server.registerTool(
    "proposal_status",
    {
      description:
        "Where a proposal stands: pending, approved (with the result, and the Bot's id when one was made), declined, or expired.",
      inputSchema: z.object({
        proposal: z.string().describe("The id propose_bot returned."),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ proposal }) => answer(chat.proposalStatus(proposal)),
  );
  return server;
}

if (import.meta.main) {
  const url = process.env.OPENBOT_URL?.trim();
  const token = process.env.OPENBOT_TOKEN?.trim();
  if (!url || !token) {
    console.error(
      "Set OPENBOT_URL to the OpenBot address and OPENBOT_TOKEN to an API token.",
    );
    process.exit(1);
  }
  await serve(createBotChat({ url, token })).connect(
    new StdioServerTransport(),
  );
}
