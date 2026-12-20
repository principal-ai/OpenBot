/**
 * Starts the Bot that outlines repositories the moment an outline is asked for.
 *
 * WHY. Asking the trails site for an outline only writes the ask down there: that site cannot start
 * a Bot, so the Bot's routine comes for it, up to a quarter of an hour later. Whoever has just added
 * a repository is watching its page for that whole time. The ask passes through here on its way to
 * the site, and here a Bot can be started at once, by a message. So when the site says it has taken
 * a new ask, the Bot is told to go and take it.
 *
 * NEVER IN THE WAY. The routine still runs, and the site gives each ask to one taker only. So a
 * message that is not sent, or a Bot the caller's token cannot reach, costs the wait and nothing else.
 */

type ToolResult = { content?: Array<{ type?: string; text?: string }>; isError?: boolean };

/** How the site's answer to a new ask reads. One it refuses, or has already, reads otherwise. */
const ASKED = /has been asked to outline/;
const WITHIN = /, which starts within 15 minutes/;

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/**
 * What the Bot is told: what its routine is, with the repository that was asked for. Many asks may
 * be waiting, oldest first, and the site gives the named one ahead of them. A name that is not a
 * plain org/name is left out, since it would be read as part of the instruction.
 */
export function outlineNudge(repo: unknown): string {
  const named = typeof repo === "string" && REPO.test(repo) ? ` ${repo}` : "";
  return `Outline what is wanted. Read your instructions and do the set up, then do Job 1 once: run \`bun trails.js wanted${named}\`. If it names a repository, outline that one as Job 1 says, and do nothing else in this run. If it says no outline is wanted, say so and stop.`;
}

/** Whether the site's answer says a new ask was taken, which is the only time the Bot is started. */
export function outlineWasAsked(result: unknown): boolean {
  const answer = result as ToolResult | null;
  if (!answer || answer.isError) return false;
  return (answer.content ?? []).some((part) => part.type === "text" && ASKED.test(part.text ?? ""));
}

/** The site's answer, saying the Bot has been started and not that it will be along. */
export function toldAtOnce<T>(result: T): T {
  const answer = result as ToolResult;
  return {
    ...answer,
    content: (answer.content ?? []).map((part) =>
      part.type === "text" && part.text ? { ...part, text: part.text.replace(WITHIN, ", and it has been told to start now") } : part,
    ),
  } as T;
}
