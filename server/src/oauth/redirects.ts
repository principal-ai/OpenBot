/**
 * Which addresses an app may be sent back to, and how a requested one is matched to a registered one.
 *
 * A code is a credential, and where it is sent decides who gets it. So an address is matched exactly,
 * with the one exception RFC 8252 requires for an app on the person's own computer: a loopback address
 * may use any port, because such an app cannot know its port until it starts listening.
 */

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Where Claude's own apps send people back to. A known destination, so the consent screen can say so. */
const VERIFIED = new Map([
  ["claude.ai", "/api/mcp/auth_callback"],
  ["claude.com", "/api/mcp/auth_callback"],
]);

function parse(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const isLoopback = (url: URL) =>
  url.protocol === "http:" && LOOPBACK.has(url.hostname);

/** Whether an app may register this address at all. */
export function acceptableRedirect(value: string): boolean {
  const url = parse(value);
  if (!url || url.hash || url.username || url.password) return false;
  return url.protocol === "https:" || isLoopback(url);
}

/** The address with its port left out, for comparing loopback addresses. */
const withoutPort = (url: URL) =>
  `${url.protocol}//${url.hostname}${url.pathname}${url.search}`;

/** Whether `requested` is one of the registered addresses. */
export function redirectIsRegistered(
  requested: string,
  registered: readonly string[],
): boolean {
  const asked = parse(requested);
  if (!asked || !acceptableRedirect(requested)) return false;
  return registered.some((entry) => {
    if (entry === requested) return true;
    const known = parse(entry);
    return (
      known !== null &&
      isLoopback(asked) &&
      isLoopback(known) &&
      withoutPort(asked) === withoutPort(known)
    );
  });
}

/** What the consent screen says about where the app goes next. */
export function describeRedirect(value: string): {
  host: string;
  /** One of Claude's own apps. */
  verified: boolean;
  /** An app running on the person's own computer. */
  local: boolean;
} {
  const url = parse(value);
  if (!url) return { host: value, verified: false, local: false };
  return {
    host: url.host,
    verified: VERIFIED.get(url.hostname) === url.pathname,
    local: isLoopback(url),
  };
}

/** `resource` as clients send it, in the one form it is compared in: lower-case origin, no trailing slash. */
export function canonicalResource(value: string): string | null {
  const url = parse(value);
  if (!url || url.hash || (url.protocol !== "https:" && !isLoopback(url)))
    return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
