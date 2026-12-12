import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { userRoles, users } from "../db/schema/core";
import type { createApiTokenStore } from "./api-tokens";

/**
 * One account nobody signs in as, for a public page's chat.
 *
 * A token stands in for the person who made it, so a page that strangers use, given a person's token,
 * files every stranger's conversation under that person and has its Bot act as them. This account is
 * the person such a page uses instead. It owns nothing, has connected nothing, and cannot sign in:
 * its address is under `.invalid`, which no sign-in provider will vouch for, and it has no password.
 *
 * IT IS CONFIGURATION AND NOTHING ELSE. The deployment names its one token and the Bots that token
 * reaches, and that is all it has. The token is kept to its named Bots, so those Bots answer
 * strangers and act on nothing (`answersStrangers` in index.ts), and it can only chat
 * (delivery/routes.ts). Any other token the account holds is ended each time the server starts, and
 * so is this one when the settings are removed. A new value replaces the one before.
 *
 * A BOT IS REACHED THE WAY ANY TEAMMATE REACHES ONE. Naming a Bot here does not hand it over: its
 * owner publishes it to this account's address, or it is public. A Bot listed and not yet published
 * is simply not found, which is what a page asking for it is told.
 */

/** The address the account is filed under. Fixed, so it can be found when the settings are gone. */
export const MACHINE_ACCOUNT_EMAIL = "machine-account@openbot.invalid";
export const MACHINE_ACCOUNT_NAME = "Machine account";

/** The same shape a token made in Settings has, so the same guard reads it. */
const TOKEN = /^obt_[A-Za-z0-9_-]{43}$/;

export type MachineAccount = {
  token: string;
  /** The Bots the token reaches, once each is published to the account or public. */
  agentIds: string[];
};

/** The account from the deployment's settings, or null where none is set up. */
export function machineAccountFrom(
  environment: Record<string, string | undefined>,
): MachineAccount | null {
  const token = environment.MACHINE_ACCOUNT_TOKEN?.trim() ?? "";
  const agentIds = (environment.MACHINE_ACCOUNT_AGENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (!token && agentIds.length === 0) return null;
  // Half a setup is a mistake. The server logs this and leaves the account off; it does not stop.
  if (!token || agentIds.length === 0)
    throw new Error(
      "MACHINE_ACCOUNT_TOKEN and MACHINE_ACCOUNT_AGENT_IDS must be set together, or neither.",
    );
  if (!TOKEN.test(token))
    throw new Error(
      "MACHINE_ACCOUNT_TOKEN must be obt_ followed by 43 characters: echo \"obt_$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')\"",
    );
  return { token, agentIds: [...new Set(agentIds)].slice(0, 20) };
}

/**
 * Make the account match the settings: the person, their role and their one token, or no token.
 *
 * Run once as the server starts. With no settings and no such person there is nothing to do, and the
 * person is never removed: their conversations are the record of what the page was asked.
 */
export async function applyMachineAccount(
  database: Database,
  tokens: Pick<ReturnType<typeof createApiTokenStore>, "setMachineToken">,
  account: MachineAccount | null,
): Promise<void> {
  const find = async () =>
    (
      await database
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${MACHINE_ACCOUNT_EMAIL}`)
    )[0]?.id ?? null;
  let userId = await find();
  if (!account) {
    if (userId) await tokens.setMachineToken(userId, null);
    return;
  }
  if (!userId) {
    await database
      .insert(users)
      .values({
        id: randomUUID(),
        email: MACHINE_ACCOUNT_EMAIL,
        name: MACHINE_ACCOUNT_NAME,
      })
      .onConflictDoNothing();
    userId = await find();
  }
  if (!userId) throw new Error("The machine account could not be created.");
  // Every Bot lookup reads the person's role, and a person with none is refused.
  await database
    .insert(userRoles)
    .values({ userId, role: "user" })
    .onConflictDoNothing();
  await tokens.setMachineToken(userId, account);
}
