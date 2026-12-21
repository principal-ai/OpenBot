/**
 * The Bot conversation client behind the Bot chat MCP: it talks to the delivery routes
 * (`/api/delivery/...`) with an API token, so everything a token may or may not do is decided by the
 * routes and not here. It is given the `fetch` to use, which is a real network fetch for the stdio
 * script and an in-process call into the server for the hosted `/mcp`.
 */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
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
        `Principal AI answered ${response.status}${said?.error ? `: ${said.error}` : ""}`,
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
        note: "The Bot stopped for its person's decision (an approval or a question). It continues once they answer in Principal AI.",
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
      if (!sent.id) throw new Error("Principal AI did not take the message.");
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
      maxMinutes?: number;
      freshContext?: boolean;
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
          ...(input.maxMinutes ? { maxMinutes: input.maxMinutes } : {}),
          ...(input.freshContext === undefined
            ? {}
            : { freshContext: input.freshContext }),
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
    /** How many minutes one firing of a routine may take; null puts the default back. */
    async setRoutineTimeLimit(
      conversation: string,
      routine: string,
      maxMinutes: number | null,
    ) {
      return call(
        `${at(conversation)}/routines${at(routine)}/time-limit`,
        { maxMinutes },
        "PUT",
      );
    },
    /** Whether every firing of a routine starts from nothing, without the conversation so far. */
    async setRoutineFreshContext(
      conversation: string,
      routine: string,
      freshContext: boolean,
    ) {
      return call(
        `${at(conversation)}/routines${at(routine)}/fresh-context`,
        { freshContext },
        "PUT",
      );
    },
    /** One Bot in full: what it is told, and the servers and tools it may use. */
    async readBot(bot: string) {
      return (
        await call<{ bot: Record<string, unknown> }>(
          `/${encodeURIComponent(bot)}`,
          undefined,
          "GET",
          `${delivery}/bots`,
        )
      ).bot;
    },
    /** Sets a Bot's own model at once, null for the deployment's default. Nobody is asked. */
    async setBotModel(bot: string, model: string | null) {
      return call<Record<string, unknown>>(
        `/${encodeURIComponent(bot)}/model`,
        { model },
        "PUT",
        `${delivery}/bots`,
      );
    },
    /**
     * Asks the token's person to create something. Nothing is made until they answer in Principal AI,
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
              instructions?: string;
              skills?: string[];
              servers?: {
                title: string;
                url: string;
                tools?: string[];
                needsKey?: boolean;
              }[];
            };
          }
        | {
            kind: "mcp_server";
            payload: { title: string; url: string; needsKey?: boolean };
          }
        | {
            kind: "bot_audience";
            payload:
              | { agentId: string; audience: "team" }
              | {
                  agentId: string;
                  audience: "people";
                  emails: string[];
                  groups: string[];
                };
          }
        | {
            kind: "bot_edit";
            payload: { agentId: string; instructions: string };
          }
        | {
            kind: "bot_tools";
            payload: { agentId: string; url: string; tools: string[] };
          }
        | {
            kind: "bot_model";
            payload: { agentId: string; model: string | null };
          }
        | {
            kind: "bot_isolated";
            payload: { agentId: string; isolated: boolean };
          }
        | {
            kind: "bot_browser";
            payload: { agentId: string; browser: boolean };
          }
        | {
            kind: "bot_delete";
            payload: { agentId: string };
          },
    ) {
      const { proposal } = await call<{ proposal: Record<string, unknown> }>(
        "",
        input,
        "POST",
        `${delivery}/proposals`,
      );
      return {
        ...proposal,
        note: "Waiting for the person. They answer in Principal AI under Settings, API tokens (review_url opens that page). Check with proposal_status.",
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
