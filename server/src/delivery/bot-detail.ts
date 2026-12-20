/**
 * One Bot as a proposing token reads it: what it is told, and which tools of which MCP servers it
 * may use.
 *
 * A token that proposes new instructions or more tools for a Bot has to know what is there first.
 * Without this it guesses, and a guessed server address is one the person's card cannot match.
 */
import type { BotDetail, BotModels } from "./routes";

/** An address as it is shown to a token: without its query or fragment, where a key may ride. */
export function shownAddress(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

/**
 * `refs` are the Bot's tool grants that its servers still list, each `<serverId>/<toolName>`. A
 * server's id holds no `/`, so the first one ends it. `serversById` reads the servers named.
 */
export async function botDetailOf(
  profile: {
    id: string;
    name: string;
    title: string;
    roleDescription: string;
    instructions?: string | null;
    /** The Bot's own model; null for none. */
    model?: string | null;
    /** Whether it runs on this deployment's model, so a model can be set for it at all. */
    runsOnOpenBotModel?: boolean;
    /** Whether its owner asked for a computer of its own. */
    isolated?: boolean;
    /** Whether it is given the browser on its computer. Absent is yes. */
    browser?: boolean;
  },
  refs: string[],
  serversById: (
    ids: string[],
  ) => Promise<{ id: string; title: string; url: string }[]>,
  /** What its model may be set to. Given only where there is a list to read. */
  models?: BotModels,
): Promise<BotDetail> {
  const byServer = new Map<string, string[]>();
  for (const ref of refs) {
    const cut = ref.indexOf("/");
    if (cut <= 0) continue;
    const held = byServer.get(ref.slice(0, cut)) ?? [];
    held.push(ref.slice(cut + 1));
    byServer.set(ref.slice(0, cut), held);
  }
  const servers =
    byServer.size === 0 ? [] : await serversById([...byServer.keys()]);
  return {
    id: profile.id,
    name: profile.name,
    title: profile.title,
    description: profile.roleDescription,
    instructions: profile.instructions?.trim() || null,
    servers: servers
      .map((server) => ({
        title: server.title,
        url: shownAddress(server.url),
        tools: (byServer.get(server.id) ?? []).sort(),
      }))
      .sort((a, b) => a.title.localeCompare(b.title)),
    isolated: profile.isolated === true,
    browser: profile.browser !== false,
    // Only for a Bot that runs on this deployment's model: any other chooses its own.
    ...(profile.runsOnOpenBotModel
      ? { model: profile.model ?? null, ...(models ? { models } : {}) }
      : {}),
  };
}
