import { jwtVerify } from "jose";

/**
 * One other site of ours that signs people in itself and hands them over, so they reach their Bots
 * from that site without seeing this one's sign-in.
 *
 * WHY. The public site signs a person in with GitHub and already knows who they are. Sending them
 * here to sign in a second time, and then to a consent screen, is a second product in the middle of
 * the first. The site's server instead tells this server, in a statement it signs, who is signed in,
 * and is given a token that stands in for that person, as an app that signed in with OAuth is.
 *
 * WHAT IS TRUSTED. The site, entirely, for who a person is: a statement that verifies is believed.
 * That is why it is one site, named by the deployment, sharing a secret only the two servers hold,
 * and off unless all of its settings are present. A statement names this server as its audience and
 * the site as its issuer, lasts minutes, and says the provider's own id for the person, the name
 * they go by there and an email address the provider has verified.
 *
 * WHAT IT IS KEPT TO. The token reaches the Bots the deployment lists, where the person can reach
 * them, and their principal Bot. It cannot propose. An administrator is never handed over: someone
 * who holds the site's secret could otherwise become one. The admission rules a sign-in here applies
 * (the domain list, the deny list) apply to a person handed over too (see index.ts).
 *
 * IT IS CONFIGURATION AND NOTHING ELSE, like the review account (review.ts): changing or removing
 * the settings turns it off, and the grants it opened are ordinary grants the person can see and end
 * in Settings.
 */

/** The grant type a statement is sent under at `/oauth/token` (RFC 7523). */
export const HANDOVER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";

/** A secret shorter than this is short enough to guess. It is the only thing a statement is checked against. */
export const HANDOVER_SECRET_MIN = 32;

/** A statement is believed for this long after it was signed, and no longer, whatever it says of itself. */
export const HANDOVER_MAX_AGE_SECONDS = 300;

export type HandoverSite = {
  /** The site's address, which a statement names as its issuer. */
  issuer: string;
  secret: string;
  /** The Bots a handed-over person's token names. Ones they cannot reach are left out. */
  agentIds: string[];
  /** What the connection is called where the person sees it, in Settings. */
  name: string;
};

/** Who a statement says is signed in at the site. */
export type HandoverPerson = {
  provider: "github";
  /** The provider's own id for the person, which does not change. */
  subject: string;
  /** What they go by there. */
  handle: string;
  /** An address the provider has verified is theirs, lower-cased. */
  email: string;
};

/** The site from the deployment's settings, or null where none is set up. */
export function handoverFrom(
  environment: Record<string, string | undefined>,
): HandoverSite | null {
  const issuer = (environment.HANDOVER_ISSUER ?? "").trim().replace(/\/+$/, "");
  const secret = environment.HANDOVER_SECRET ?? "";
  const agentIds = (environment.HANDOVER_AGENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (!issuer && !secret && agentIds.length === 0) return null;
  // Half a setup is a mistake. The server logs this and leaves the handover off; it does not stop.
  if (!issuer || !secret || agentIds.length === 0)
    throw new Error(
      "HANDOVER_ISSUER, HANDOVER_SECRET and HANDOVER_AGENT_IDS must be set together, or none of them.",
    );
  let parsed: URL | null = null;
  try {
    parsed = new URL(issuer);
  } catch {
    parsed = null;
  }
  if (!parsed || parsed.protocol !== "https:" || parsed.origin !== issuer)
    throw new Error(
      "HANDOVER_ISSUER must be the site's https address and nothing after it, for example https://example.com.",
    );
  if (secret.length < HANDOVER_SECRET_MIN)
    throw new Error(
      `HANDOVER_SECRET must be at least ${HANDOVER_SECRET_MIN} characters: openssl rand -base64 48`,
    );
  const name = environment.HANDOVER_NAME?.trim().slice(0, 60) || parsed.host;
  return {
    issuer,
    secret,
    agentIds: [...new Set(agentIds)].slice(0, 20),
    name,
  };
}

/** Why a statement was not believed. Never sent to the caller, who is told only that it was not. */
export class HandoverRefused extends Error {}

const SUBJECT = /^github:([1-9][0-9]{0,18})$/;
const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/**
 * Who a statement says is signed in, or a HandoverRefused saying why it is not believed.
 *
 * `audience` is this server's own address: a statement made for another server is not for this one.
 */
export async function verifyHandover(
  site: Pick<HandoverSite, "issuer" | "secret">,
  statement: string,
  audience: string,
  now: Date = new Date(),
): Promise<HandoverPerson> {
  let claims: Record<string, unknown>;
  try {
    ({ payload: claims } = await jwtVerify(
      statement,
      new TextEncoder().encode(site.secret),
      {
        algorithms: ["HS256"],
        issuer: site.issuer,
        audience,
        maxTokenAge: HANDOVER_MAX_AGE_SECONDS,
        requiredClaims: ["iat", "exp", "sub"],
        clockTolerance: 30,
        currentDate: now,
      },
    ));
  } catch (error) {
    throw new HandoverRefused(
      error instanceof Error ? error.message : "not verified",
    );
  }
  const subject = SUBJECT.exec(
    typeof claims.sub === "string" ? claims.sub : "",
  );
  if (!subject) throw new HandoverRefused("no provider id");
  const handle = typeof claims.login === "string" ? claims.login : "";
  if (!HANDLE.test(handle)) throw new HandoverRefused("no handle");
  const email =
    typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  // Only an address the provider itself has verified: it is what decides whose account this is.
  if (claims.email_verified !== true || !EMAIL.test(email))
    throw new HandoverRefused("no verified email");
  return { provider: "github", subject: subject[1] as string, handle, email };
}
