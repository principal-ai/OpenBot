import { createHash } from "node:crypto";

/**
 * One account that signs in with a password, for whoever reviews an app before a store lists it.
 *
 * A reviewer is handed an email address and a password and nothing else. They cannot get through
 * somebody's Google sign-in, with its second factor and its device checks, so without this an app
 * that signs in here cannot be reviewed at all.
 *
 * It is one account, named by the deployment, and it is off unless all three settings are present.
 * The account must already exist: its owner signs in once the ordinary way, which is what makes the
 * person and gives them their role. A password here opens the same grant the consent screen would,
 * for the Bots the deployment lists and without "can propose", so a reviewer reaches what an app
 * could reach for that person and nothing wider.
 *
 * IT IS CONFIGURATION AND NOTHING ELSE. The grant is never listed in Settings and cannot be ended
 * there. It is limited to chat: a reviewer may start conversations and send a few messages a day, and
 * may not set routines or propose anything. It ends when the settings that allowed it change or are
 * removed, which is checked each time the server starts, and a new sign-in replaces the one before.
 * A Bot it talks to cannot set up a routine, goal or trigger for it either (`useRoutineBlock`), and
 * the Bots listed should be ones without a computer, apps or the skills that make Bots and skills.
 */

/** Messages the reviewer may send in a day, unless the deployment says otherwise. */
export const REVIEW_MESSAGES_PER_DAY = 20;

/** Short enough to guess is short enough to refuse. This is the only thing between a guess and the account. */
export const REVIEW_PASSWORD_MIN = 20;

export type ReviewAccount = {
  /** Lower-cased, as it is compared. */
  email: string;
  password: string;
  /** The Bots the reviewer's app is given. Ones the account cannot talk to are left out when it signs in. */
  agentIds: string[];
  /** Messages the grant may send in a UTC day. */
  messagesPerDay: number;
  /**
   * A fingerprint of these settings, kept on the grant they opened. A different password, address or
   * list of Bots gives a different one, and a grant with another is ended at start.
   */
  key: string;
};

/** The account from the deployment's settings, or null where none is set up. */
export function reviewAccountFrom(
  environment: Record<string, string | undefined>,
): ReviewAccount | null {
  const email = environment.OAUTH_REVIEW_EMAIL?.trim().toLowerCase();
  const password = environment.OAUTH_REVIEW_PASSWORD ?? "";
  const agentIds = (environment.OAUTH_REVIEW_AGENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (!email && !password && agentIds.length === 0) return null;
  // Half a setup is a mistake. The server logs this and leaves the account off; it does not stop.
  if (!email || !password || agentIds.length === 0)
    throw new Error(
      "OAUTH_REVIEW_EMAIL, OAUTH_REVIEW_PASSWORD and OAUTH_REVIEW_AGENT_IDS must be set together, or none of them.",
    );
  if (password.length < REVIEW_PASSWORD_MIN)
    throw new Error(
      `OAUTH_REVIEW_PASSWORD must be at least ${REVIEW_PASSWORD_MIN} characters.`,
    );
  const asked = Number(environment.OAUTH_REVIEW_MESSAGES_PER_DAY);
  const messagesPerDay =
    Number.isInteger(asked) && asked > 0
      ? Math.min(asked, 200)
      : REVIEW_MESSAGES_PER_DAY;
  const bots = [...new Set(agentIds)].slice(0, 20);
  const key = createHash("sha256")
    .update(JSON.stringify([email, password, bots]))
    .digest("hex");
  return { email, password, agentIds: bots, messagesPerDay, key };
}
