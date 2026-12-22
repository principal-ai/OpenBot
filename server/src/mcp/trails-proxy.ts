/**
 * Tools passed through from the trails MCP server.
 *
 * The trails server is the only place those tools and their descriptions are defined. This asks it
 * for its list and forwards calls to it unchanged. Its address comes from the deployment's own
 * setting, never from a request, so a caller cannot make this fetch anything else.
 *
 * `only` names the tools passed through. The trails server is public and offers its reading tools
 * to anyone, so a person adds it beside this one: here only what it keeps for our own servers is
 * passed on, which is the dictionary. `token` is the deployment's own key for that server, the
 * one that marks a request as ours. A caller's token is never handed to it.
 *
 * A server that is down costs only its tools. The list falls back to the last good answer, then to
 * nothing, and Principal AI's own tools carry on.
 */

export type ProxiedTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const LIST_TTL_MS = 5 * 60_000;
/** After a failed list, how long before it is asked again. */
const RETRY_MS = 30_000;
const TIMEOUT_MS = 20_000;

/** The reply to one JSON-RPC call, whether the server answered in JSON or as a one-event stream. */
async function resultOf(
  response: Response,
  server: string,
): Promise<Record<string, unknown>> {
  if (!response.ok)
    throw new Error(`The ${server} answered ${response.status}.`);
  const text = await response.text();
  const body = response.headers
    .get("content-type")
    ?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .at(-1)
    : text;
  const parsed = JSON.parse(body ?? "") as {
    result?: Record<string, unknown>;
    error?: { message?: string };
  };
  if (parsed.error)
    throw new Error(parsed.error.message ?? `The ${server} refused that.`);
  return parsed.result ?? {};
}

export function createTrailsProxy(options: {
  url: string;
  /** The deployment's key for the trails server. Left out, only what the server offers anyone is seen. */
  token?: string;
  /** The tools to pass through. Left out, all of them. */
  only?: readonly string[];
  /** What the server is called when it fails. The trails server when left out; see internal-pages.ts for the other. */
  server?: string;
  fetch?: Fetch;
  now?: () => number;
}) {
  const wire = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const server = options.server ?? "trails server";
  let cached: { tools: ProxiedTool[]; until: number } | null = null;

  async function rpc(method: string, params: unknown) {
    return resultOf(
      await wire(options.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
      server,
    );
  }

  return {
    /** The server's tools, from the cache while it is fresh. Never throws. */
    async tools(): Promise<ProxiedTool[]> {
      if (cached && now() < cached.until) return cached.tools;
      try {
        const listed = (await rpc("tools/list", {})) as {
          tools?: ProxiedTool[];
        };
        const tools = (listed.tools ?? []).filter(
          (tool) =>
            typeof tool.name === "string" &&
            tool.inputSchema &&
            (!options.only || options.only.includes(tool.name)),
        );
        cached = { tools, until: now() + LIST_TTL_MS };
      } catch {
        cached = { tools: cached?.tools ?? [], until: now() + RETRY_MS };
      }
      return cached.tools;
    },
    async owns(name: string): Promise<boolean> {
      return (await this.tools()).some((tool) => tool.name === name);
    },
    /** The server's own answer to a call, to hand back as it is. */
    call(name: string, args: unknown) {
      return rpc("tools/call", { name, arguments: args ?? {} });
    },
  };
}

export type TrailsProxy = ReturnType<typeof createTrailsProxy>;
