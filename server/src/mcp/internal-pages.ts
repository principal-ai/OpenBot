/**
 * The internal site's request tools, passed through the hosted `/mcp`.
 *
 * The internal site (internal-pages) keeps what the team asks of it: feedback on a page, a feature
 * wanted, something broken. It has an MCP server of its own, which answers to one token and not to
 * a person. This deployment holds that token and passes four of its request tools on:
 * `requests`, `request`, `add_request` and `move_request`.
 *
 * Two more read our X (Twitter) accounts that were signed in on that site: `x_accounts` and
 * `x_bookmarks`. A bookmark is as much the team's own business as a request, so they go to the
 * same people and nobody else.
 *
 * Two more are for the problem spaces: `problem_spaces` lists them with their keys, and
 * `add_to_space` files a repository under one, which is what puts it on that space's page. Following
 * a repository (follow_repository, from the trails server) does not do that, so without these a
 * person here could follow a repository and not place it. Who is filed under a space is the team's
 * own list of people to invite, so these too go to the same people and nobody else.
 *
 * WHO. Every other tool at `/mcp` is for any live token, and these are not: a request is the
 * team's own business, and the internal site admits only the addresses it lists. So the same
 * addresses are listed here (INTERNAL_PAGES_EMAILS), and only a token of one of those people is
 * offered the tools or may call them. To anybody else they do not exist. The list is kept the same
 * as the internal site's ALLOWED_EMAILS by hand. Empty, nobody is admitted.
 *
 * A token an app store's reviewer was issued is never admitted, whatever address it has.
 *
 * A write is kept by the internal site as its Bot's, not as the person who asked: its server takes
 * one token and cannot be told who is behind it.
 */
import { createTrailsProxy, type TrailsProxy } from "./trails-proxy";

/** The tools passed through. The internal site offers many more to its own Bot; none of them here. */
export const INTERNAL_PAGES_TOOLS = [
  "requests",
  "request",
  "add_request",
  "move_request",
  "x_accounts",
  "x_bookmarks",
  "problem_spaces",
  "add_to_space",
] as const;

export type InternalPagesSettings = {
  url: string;
  token: string;
  /** Lower case. */
  emails: string[];
};

export type InternalPages = {
  proxy: TrailsProxy;
  /** Whether this token is one of the people the internal site admits. */
  admits(token: string): Promise<boolean>;
};

/** The settings, or null where the internal site is not set up. */
export function internalPagesFrom(
  environment: Record<string, string | undefined>,
): InternalPagesSettings | null {
  const url = environment.INTERNAL_PAGES_MCP_URL?.trim();
  const token = environment.INTERNAL_PAGES_MCP_TOKEN?.trim();
  if (!url && !token) return null;
  // Half a setup is a mistake. The server logs this and leaves the tools off; it does not stop.
  if (!url || !token)
    throw new Error(
      "INTERNAL_PAGES_MCP_URL and INTERNAL_PAGES_MCP_TOKEN must be set together, or neither.",
    );
  const emails = (environment.INTERNAL_PAGES_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  return { url, token, emails: [...new Set(emails)] };
}

export function createInternalPages(
  settings: InternalPagesSettings,
  deps: {
    /** Whose token this is, or null for one that is not live. `review` marks an app store reviewer's. */
    resolve(
      token: string,
    ): Promise<{ userId: string; review?: boolean } | null>;
    /** The person's address, or null when there is no such person. */
    emailOf(userId: string): Promise<string | null>;
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  },
): InternalPages {
  return {
    proxy: createTrailsProxy({
      url: settings.url,
      token: settings.token,
      only: INTERNAL_PAGES_TOOLS,
      server: "internal site",
      fetch: deps.fetch,
    }),
    async admits(token) {
      if (settings.emails.length === 0) return false;
      const grant = await deps.resolve(token);
      if (!grant || grant.review) return false;
      const email = (await deps.emailOf(grant.userId))?.trim().toLowerCase();
      return Boolean(email && settings.emails.includes(email));
    },
  };
}
