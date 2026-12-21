/**
 * Starts the Bot that outlines repositories when the trails site itself asks, with no person's token.
 *
 * WHY. A visitor to the trails site may ask for a repository's outline. The site writes the ask down
 * and wants the Bot started at once. It could do that with a token made for the Bot, but a token kept
 * to its named Bots marks the Bot as one that answers strangers, and such a Bot loses its shell, which
 * is the one thing an outline needs. So the site calls here with the key the two deployments already
 * share, names a repository, and this server sends the Bot its own fixed words. Nothing the visitor
 * typed reaches the Bot: only a plain org/name, and one that is not plain is refused.
 *
 * NEVER IN THE WAY. The Bot's routine still comes for the ask, so a call refused here costs the wait.
 */
import { timingSafeEqual } from "node:crypto";
import { outlineNudge } from "./outline-nudge";

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const MAX_BODY_CHARS = 1024;

export type OutlineStartDeps = {
  /** The key shared with the trails site. Unset, every call is refused. */
  secret?: string;
  /** The Bot that outlines. Unset, there is nobody to tell. */
  bot?: string;
  /** Sends the Bot a message as its owner, in a conversation of its own, and does not wait for it. */
  tell(bot: string, text: string): Promise<void>;
};

const answer = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function sameKey(given: string, kept: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(kept);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createOutlineStart(deps: OutlineStartDeps) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return answer({ error: "Use POST." }, 405);
    const given = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!deps.secret || !given || !sameKey(given, deps.secret)) return answer({ error: "Not allowed." }, 401);
    if (!deps.bot) return answer({ error: "No Bot outlines repositories here." }, 404);
    const raw = await request.text().catch(() => "");
    if (raw.length > MAX_BODY_CHARS) return answer({ error: "Too large." }, 413);
    let repo: unknown;
    try {
      repo = (JSON.parse(raw) as { repo?: unknown } | null)?.repo;
    } catch {
      repo = undefined;
    }
    if (typeof repo !== "string" || !REPO.test(repo)) return answer({ error: "Name a repository as org/name." }, 400);
    try {
      await deps.tell(deps.bot, outlineNudge(repo));
    } catch {
      return answer({ error: "The Bot could not be told." }, 502);
    }
    return answer({ ok: true }, 202);
  };
}
