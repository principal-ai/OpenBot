/**
 * Which addresses an app may be sent back to, and how a requested one is matched to a registered one.
 *
 * A code is a credential, and where it is sent decides who gets it. So an address is matched exactly,
 * with the one exception RFC 8252 requires for an app on the person's own computer: a loopback address
 * may use any port, because such an app cannot know its port until it starts listening.
 *
 * An app on a phone has neither a web address nor a port to listen on. It is sent back through a
 * scheme of its own (RFC 8252, section 7.1), which the phone hands to the app that claims it.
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

/**
 * An installed app's own scheme, as `com.example.app:/callback`.
 *
 * The scheme must be a reversed domain name, so it has a dot in it. That is what RFC 8252 asks for,
 * and it is also what keeps every scheme a browser acts on (`javascript:`, `data:`, `file:`) out,
 * since none of those has one. There is no host: with one slash the address names a path inside the
 * app and nothing on a network.
 */
const isAppScheme = (url: URL) =>
  /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol) &&
  url.host === "" &&
  url.pathname.startsWith("/") &&
  !url.pathname.startsWith("//");

/** Whether an app may register this address at all. */
export function acceptableRedirect(value: string): boolean {
  const url = parse(value);
  if (!url || url.hash || url.username || url.password) return false;
  return url.protocol === "https:" || isLoopback(url) || isAppScheme(url);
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
  /** An installed app, sent back through a scheme of its own. `host` is then that scheme. */
  installed: boolean;
} {
  const url = parse(value);
  if (!url)
    return { host: value, verified: false, local: false, installed: false };
  const installed = isAppScheme(url);
  return {
    host: installed ? url.protocol.slice(0, -1) : url.host,
    verified: VERIFIED.get(url.hostname) === url.pathname,
    local: isLoopback(url),
    installed,
  };
}

/** `resource` as clients send it, in the one form it is compared in: lower-case origin, no trailing slash. */
export function canonicalResource(value: string): string | null {
  const url = parse(value);
  if (!url || url.hash || (url.protocol !== "https:" && !isLoopback(url)))
    return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
