import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  createAgentProfileStore,
  PRINCIPAL_BOT,
} from "../src/agents/profile-store";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { agentProfiles, agents, pluginGrants, users } from "../src/db/schema";
import type { ConnectedAppBroker } from "../src/plugins/broker";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * The Bot every person is given: made once, found again, and able to hand a question to its
 * person's other Bots without a grant for each.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
// Nowhere managed to send a Bot, so the one made here runs on its instructions.
const profiles = createAgentProfileStore(database, undefined);
const suite = `principal-bot-${randomUUID().slice(0, 8)}`;
const userIds: string[] = [];
const agentIds: string[] = [];

const refuses = (what: string) => async () => {
  throw new Error(`a principal Bot asked ${what}`);
};
const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: {
    readSecret: async () => null,
    create: refuses("the vault to create a secret"),
    updateSecret: refuses("the vault to write a secret"),
    revoke: refuses("the vault to revoke a secret"),
  },
  encryptionKey: "x".repeat(44),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  broker: {
    grantIsLocal: true,
    authProviderOf: async () => null,
    authorizations: null,
    grantsFor: async () => [],
    listApps: async () => [],
    ensureAuthConfig: async () => undefined,
    deleteAuthConfig: async () => undefined,
    authorize: refuses("the broker for a connection"),
    isConnected: async () => false,
    revoke: async () => true,
    accountName: async () => null,
  } satisfies ConnectedAppBroker,
});

afterEach(async () => {
  const mine = await database
    .select({ id: agentProfiles.agentId })
    .from(agentProfiles)
    .where(inArray(agentProfiles.ownerUserId, userIds.length ? userIds : [""]));
  const all = [...agentIds.splice(0), ...mine.map((row) => row.id)];
  if (all.length) {
    await database
      .delete(pluginGrants)
      .where(inArray(pluginGrants.agentId, all));
    await database.delete(agents).where(inArray(agents.id, all));
  }
  for (const userId of userIds.splice(0))
    await database.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  await database.$client.close();
});

async function person() {
  const id = `${suite}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Principal Test" });
  userIds.push(id);
  return id;
}

async function bot(owner: string, visibility: "public" | "private") {
  const made = await profiles.create(
    { id: owner, role: "user" },
    {
      name: "Expert",
      title: "Knows one codebase",
      roleDescription: "Answers about one codebase.",
      visibility,
      systemPrompt: "Answer about one codebase.",
    },
  );
  agentIds.push(made.id);
  return made.id;
}

describe("a person's principal Bot", () => {
  test("is made once, private to them, and found again", async () => {
    const owner = await person();
    expect(await profiles.principalOf(owner)).toBeNull();

    const id = await profiles.ensurePrincipal(owner);
    expect(id).not.toBeNull();
    expect(await profiles.ensurePrincipal(owner)).toBe(id);
    expect(await profiles.principalOf(owner)).toBe(id);

    const listed = await profiles.list({ id: owner, role: "user" });
    expect(listed.filter((profile) => profile.principal)).toEqual([
      expect.objectContaining({
        id,
        name: PRINCIPAL_BOT.name,
        visibility: "private",
        ownerUserId: owner,
      }),
    ]);
    // Somebody else neither sees it nor is given the same one.
    const other = await person();
    expect(
      await profiles.get({ id: other, role: "user" }, id as string),
    ).toBeNull();
    expect(await profiles.ensurePrincipal(other)).not.toBe(id);
  });

  test("two sign-ins at once leave one", async () => {
    const owner = await person();
    const [first, second] = await Promise.all([
      profiles.ensurePrincipal(owner),
      profiles.ensurePrincipal(owner),
    ]);
    expect(first).toBe(second);
    const rows = await database
      .select({ id: agentProfiles.agentId })
      .from(agentProfiles)
      .where(eq(agentProfiles.ownerUserId, owner));
    expect(rows).toHaveLength(1);
  });

  test("a deleted one is replaced the next time", async () => {
    const owner = await person();
    const first = (await profiles.ensurePrincipal(owner)) as string;
    await database
      .update(agentProfiles)
      .set({ deletedAt: new Date() })
      .where(eq(agentProfiles.agentId, first));
    const second = await profiles.ensurePrincipal(owner);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  test("reaches its person's other Bots and public ones, and nobody else's private ones", async () => {
    const owner = await person();
    const stranger = await person();
    const principal = (await profiles.ensurePrincipal(owner)) as string;
    const mine = await bot(owner, "private");
    const shared = await bot(stranger, "public");
    const theirs = await bot(stranger, "private");

    const reached = await plugins.botsReachableFrom(principal);
    expect(reached).toContain(mine);
    expect(reached).toContain(shared);
    expect(reached).not.toContain(theirs);
    expect(reached).not.toContain(principal);

    // An ordinary Bot still reaches only what it was granted.
    expect(await plugins.botsReachableFrom(mine)).toEqual([]);
  });
});
