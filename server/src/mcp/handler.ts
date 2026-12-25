/**
 * The Bot chat MCP, hosted: `POST /mcp`, so Claude can add Principal AI by its address.
 *
 * It speaks streamable HTTP without sessions: every request is a whole JSON-RPC message and every
 * answer plain JSON. A caller presents an API token as a bearer, and a token's reach is decided where
 * it always was, by the delivery routes. This handler holds no rule of its own. It turns each tool call
 * into the same request a script would make and sends it into the running server in process, so the
 * token guard, the Bot list, the limits and the audit trail all apply as they do for any caller, and
 * nothing about a token can be widened here.
 *
 * The dictionary tools, follow_repository, write_trail, the five that file trails in subsystem
 * models (unfiled_trails, sort_trails, make_model, move_trail, merge_models) and the two outline tools are passed through from the
 * trails server, which keeps them for our own servers. Its reading tools are public: a person adds that server beside this one.
 *
 * The internal site's request tools are passed through too, and those are the one thing here that
 * is not for every token: see internal-pages.ts.
 */
import { z } from "zod";
import { createBotChat } from "./bot-chat";
import { botChatTools } from "./tools";
import { outlineNudge, outlineWasAsked, toldAtOnce } from "./outline-nudge";
import type { InternalPages } from "./internal-pages";
import type { TrailsProxy } from "./trails-proxy";

const SERVER = {
  name: "principal-ai-team",
  version: "1.0.0",
  icons: [
    {
      src: "https://principalai.stream/icon-512.png",
      mimeType: "image/png",
      sizes: ["512x512"],
    },
  ],
};
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
/** A request may last 100 seconds behind Cloudflare, so a send waits less than that. */
const LIMITS = { defaultWait: 60, maxWait: 85 };
const BEARER = /^Bearer (obt_[A-Za-z0-9_-]{43})$/;
const INTERNAL = "http://openbot.internal";
/** Largest request body, and the most messages in one batch. */
const MAX_BODY_CHARS = 256 * 1024;
const MAX_BATCH = 20;

export type McpHandlerDeps = {
  /** Sends a request into this server as any other caller would be served, with its full guards. */
  dispatch(request: Request): Response | Promise<Response>;
  /** Whether a token is a live one. Asked once per request, so a bad token is refused at the door. */
  verify(token: string): Promise<boolean>;
  trails?: TrailsProxy;
  /** The internal site's request tools, for the people it admits and nobody else. */
  pages?: InternalPages;
  /** The Bot that outlines repositories, started at once when an outline is asked for. See outline-nudge.ts. */
  outlineBot?: string;
  /** Where the OAuth discovery document is, so a 401 can tell an app how to sign in. */
  resourceMetadata?: string;
  /** Where the app lives, so a proposal can say which page the person answers it on. */
  appUrl?: string;
};

type Rpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const reply = (id: Rpc["id"], result: unknown) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result,
});
const fail = (id: Rpc["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});
const toolText = (value: string, isError = false) => ({
  content: [{ type: "text", text: value }],
  ...(isError ? { isError } : {}),
});

export function createMcpHandler(deps: McpHandlerDeps) {
  const tools = botChatTools(LIMITS);

  const listOwn = () =>
    tools.map((tool) => {
      const { $schema: _omit, ...inputSchema } = z.toJSONSchema(
        tool.input,
      ) as Record<string, unknown>;
      return {
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema,
        // Both hints, said outright for every tool: a directory's check reads a missing one as unset.
        annotations: {
          title: tool.title,
          readOnlyHint: tool.readOnly === true,
          destructiveHint: tool.destructive === true,
        },
      };
    });

  async function call(token: string, name: string, args: unknown) {
    const own = tools.find((tool) => tool.name === name);
    if (own) {
      const parsed = own.input.safeParse(args ?? {});
      if (!parsed.success)
        return toolText(
          `Those arguments don't fit: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}.`,
          true,
        );
      const chat = createBotChat({
        url: INTERNAL,
        token,
        fetch: async (url, init) => deps.dispatch(new Request(url, init)),
      });
      try {
        const result = await own.run(chat, parsed.data as never);
        // A proposal waits on a page, so the answer says where, for the agent to open or hand over.
        const answer =
          name.startsWith("propose_") && deps.appUrl && result
            ? {
                ...(result as object),
                review_url: `${deps.appUrl.replace(/\/+$/, "")}/settings/proposals`,
              }
            : result;
        return toolText(JSON.stringify(answer, null, 2));
      } catch (error) {
        return toolText(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    }
    if (deps.trails && (await deps.trails.owns(name))) {
      try {
        const result = await deps.trails.call(name, args);
        if (
          name !== "request_outline" ||
          !deps.outlineBot ||
          !outlineWasAsked(result)
        )
          return result;
        // The ask is written down. Now the Bot is told, in a conversation of its own, and not waited for.
        try {
          await createBotChat({
            url: INTERNAL,
            token,
            fetch: async (url, init) => deps.dispatch(new Request(url, init)),
          }).sendMessage({
            bot: deps.outlineBot,
            text: outlineNudge((args as { repo?: unknown } | null)?.repo),
            waitSeconds: 0,
          });
          return toldAtOnce(result);
        } catch {
          return result;
        }
      } catch (error) {
        return toolText(
          error instanceof Error
            ? error.message
            : "The trails server could not be reached.",
          true,
        );
      }
    }
    // To a token the internal site does not admit, its tools do not exist: the same answer as any unknown name.
    if (
      deps.pages &&
      (await deps.pages.proxy.owns(name)) &&
      (await deps.pages.admits(token))
    ) {
      try {
        return await deps.pages.proxy.call(name, args);
      } catch (error) {
        return toolText(
          error instanceof Error
            ? error.message
            : "The internal site could not be reached.",
          true,
        );
      }
    }
    return null;
  }

  /** Every tool this token is offered. Principal AI's own come first and are never shadowed, then the trails server's. */
  async function listFor(token: string) {
    const listed: { name: string }[] = listOwn();
    const add = (extras: { name: string }[]) => {
      for (const extra of extras)
        if (!listed.some((tool) => tool.name === extra.name))
          listed.push(extra);
    };
    add((await deps.trails?.tools()) ?? []);
    if (deps.pages && (await deps.pages.admits(token)))
      add(await deps.pages.proxy.tools());
    return listed;
  }

  async function handle(token: string, message: Rpc) {
    const { id, method } = message;
    const params = message.params ?? {};
    switch (method) {
      case "initialize": {
        const asked = String(params.protocolVersion ?? "");
        return reply(id, {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: SERVER,
          instructions:
            "Talk to the person's Principal AI Bots, set their routines, and ask them to create a Bot or add a server. Anything that creates something waits for the person's approval in Principal AI. Dictionary tools say what a term of the trade means and propose new ones. follow_repository starts reading a public repository's merged pull requests; a routine for the Trail Builder then makes its trails, and write_trail makes one here for a merged pull request. sort_trails files a repository's trails in its subsystem models make_model makes one for a trail that fit none, move_trail files a trail in another model, and merge_models proposes that models are one behaviour. To search and read code trails, add the public Principal AI connector as well.",
        });
      }
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, { tools: await listFor(token) });
      case "tools/call": {
        const result = await call(
          token,
          String(params.name ?? ""),
          params.arguments,
        );
        return result
          ? reply(id, result)
          : fail(id, -32602, `Unknown tool: ${String(params.name)}`);
      }
      default:
        // A message with no id is a notification, and none is answered.
        return id === undefined
          ? null
          : fail(id, -32601, `Method not found: ${String(method)}`);
    }
  }

  return async function mcp(request: Request): Promise<Response> {
    if (request.method !== "POST")
      return new Response("Use POST.", {
        status: 405,
        headers: { allow: "POST" },
      });
    const token = BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
    const presented = request.headers.get("authorization") !== null;
    if (!token || !(await deps.verify(token)))
      return new Response(
        JSON.stringify({ error: "This token is not accepted." }),
        {
          status: 401,
          headers: {
            "content-type": "application/json",
            // Claude starts a sign-in from this header, and only from a 401 at this layer.
            "www-authenticate": deps.resourceMetadata
              ? `Bearer ${presented ? 'error="invalid_token", ' : ""}resource_metadata="${deps.resourceMetadata}"`
              : 'Bearer realm="openbot"',
          },
        },
      );
    // A message is small, and a batch is a few of them: neither may fan out into thousands of calls.
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS)
      return new Response(
        JSON.stringify(fail(null, -32600, "That request is too large.")),
        {
          status: 413,
          headers: { "content-type": "application/json" },
        },
      );
    const body = (() => {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return undefined;
      }
    })();
    if (Array.isArray(body) && body.length > MAX_BATCH)
      return new Response(
        JSON.stringify(fail(null, -32600, "That batch is too large.")),
        {
          status: 400,
          headers: { "content-type": "application/json" },
        },
      );
    if (body === undefined || body === null || typeof body !== "object")
      return new Response(
        JSON.stringify(fail(null, -32700, "That was not JSON.")),
        {
          status: 400,
          headers: { "content-type": "application/json" },
        },
      );
    const answers = (
      await Promise.all(
        ((Array.isArray(body) ? body : [body]) as Rpc[]).map((m) =>
          handle(token, m),
        ),
      )
    ).filter((a) => a !== null);
    if (answers.length === 0) return new Response(null, { status: 202 });
    return new Response(
      JSON.stringify(Array.isArray(body) ? answers : answers[0]),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
      },
    );
  };
}
