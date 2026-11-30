import { afterAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  createCredentialStore,
  decryptSecret,
  encryptSecret,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { credentials, identityLinks } from "../src/db/schema";
import {
  createGithubTokenService,
  createGithubTokenVault,
  GithubLinkRequiredError,
} from "../src/identity/github-token";
import { createIdentityStore } from "../src/identity/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const credentialStore = createCredentialStore(database);
const identityStore = createIdentityStore(database, credentialStore);
const vault = createGithubTokenVault(database, credentialStore);
const key = randomBytes(32).toString("base64");
const realm = `test-${randomUUID()}`;
const createdCredentials: string[] = [];
const NOW = new Date("2026-11-29T12:00:00Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

afterAll(async () => {
  await database.delete(identityLinks).where(eq(identityLinks.realm, realm));
  if (createdCredentials.length)
    await database
      .delete(credentials)
      .where(inArray(credentials.id, createdCredentials));
  await database.$client.close();
});

type Tokens = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  refreshTokenExpiresAt: string | null;
};

/** A person with a connected GitHub account whose token is as given, stored the way connecting stores it. */
async function connectedPerson(tokens: Tokens) {
  const userId = `user-${randomUUID()}`;
  const { id: credentialId } = await credentialStore.create({
    kind: "connector",
    provider: "github-user-token",
    keyId: `${userId}:${randomUUID()}`,
    metadata: { login: "dana" },
    encryptedValue: await encryptSecret(key, JSON.stringify(tokens)),
  });
  createdCredentials.push(credentialId);
  await identityStore.linkVerified(
    { provider: "github", realm, subject: randomUUID() },
    userId,
    { method: "oauth", handle: "dana", credentialId },
  );
  return { userId, credentialId };
}

function service(fetchImpl: typeof fetch) {
  return createGithubTokenService({
    clientId: "client",
    clientSecret: "shh",
    encryptionKey: key,
    links: identityStore,
    vault,
    fetchImpl,
    now: () => NOW,
  });
}

const expired: Tokens = {
  accessToken: "old-access",
  refreshToken: "refresh-1",
  expiresAt: iso(-HOUR),
  refreshTokenExpiresAt: iso(100 * HOUR),
};

async function stored(credentialId: string): Promise<Tokens> {
  const [row] = await database
    .select({ value: credentials.encryptedValue })
    .from(credentials)
    .where(eq(credentials.id, credentialId));
  return JSON.parse(await decryptSecret(key, row?.value ?? ""));
}

function countingGithub(onCall?: () => Promise<void>) {
  const calls: unknown[] = [];
  const fetchImpl = (async (_url: unknown, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    await onCall?.();
    return new Response(
      JSON.stringify({
        access_token: "new-access",
        refresh_token: "refresh-2",
        expires_in: 8 * 3600,
        refresh_token_expires_in: 180 * 24 * 3600,
      }),
    );
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

test("an expired token is renewed and the rotated refresh token is the one that persists", async () => {
  const { userId, credentialId } = await connectedPerson(expired);
  const github = countingGithub();
  expect(await service(github.fetchImpl).tokenFor(userId)).toBe("new-access");
  const row = await stored(credentialId);
  expect(row.accessToken).toBe("new-access");
  expect(row.refreshToken).toBe("refresh-2");
  expect(row.expiresAt).toBe(iso(8 * HOUR));
});

test("requests racing across separate services spend the refresh token once", async () => {
  const { userId, credentialId } = await connectedPerson(expired);
  // Slow enough that every request is queued on the row lock before the first one answers.
  const github = countingGithub(() => new Promise((r) => setTimeout(r, 150)));
  const a = service(github.fetchImpl);
  const b = service(github.fetchImpl);
  const tokens = await Promise.all([
    a.tokenFor(userId),
    b.tokenFor(userId),
    a.tokenFor(userId),
    b.tokenFor(userId),
  ]);
  expect(tokens).toEqual([
    "new-access",
    "new-access",
    "new-access",
    "new-access",
  ]);
  expect(github.calls).toHaveLength(1);
  expect(github.calls[0]).toMatchObject({ refresh_token: "refresh-1" });
  expect((await stored(credentialId)).refreshToken).toBe("refresh-2");
});

test("a token that has not run out is read back without a call to GitHub", async () => {
  const { userId } = await connectedPerson({
    ...expired,
    accessToken: "still-good",
    expiresAt: iso(HOUR),
  });
  const github = countingGithub();
  expect(await service(github.fetchImpl).tokenFor(userId)).toBe("still-good");
  expect(github.calls).toHaveLength(0);
});

test("a refresh token GitHub refuses revokes the credential and marks the connection", async () => {
  const { userId, credentialId } = await connectedPerson(expired);
  const dead = (async () =>
    new Response(
      JSON.stringify({ error: "bad_refresh_token" }),
    )) as unknown as typeof fetch;
  const error = await service(dead)
    .tokenFor(userId)
    .catch((e) => e);
  expect(error).toBeInstanceOf(GithubLinkRequiredError);
  expect(error.reason).toBe("reconnect");

  const [credential] = await database
    .select({ revokedAt: credentials.revokedAt })
    .from(credentials)
    .where(eq(credentials.id, credentialId));
  expect(credential?.revokedAt).not.toBeNull();
  const [link] = await identityStore.identitiesFor(userId);
  expect(link?.status).toBe("needs_reconnect");

  // And the next ask says reconnect without calling GitHub again.
  const github = countingGithub();
  const again = await service(github.fetchImpl)
    .tokenFor(userId)
    .catch((e) => e);
  expect(again.reason).toBe("reconnect");
  expect(github.calls).toHaveLength(0);
});

test("GitHub being down leaves the stored tokens untouched and the lock released", async () => {
  const { userId, credentialId } = await connectedPerson(expired);
  const down = (async () =>
    new Response("{}", { status: 503 })) as unknown as typeof fetch;
  const error = await service(down)
    .tokenFor(userId)
    .catch((e) => e);
  expect(error).not.toBeInstanceOf(GithubLinkRequiredError);
  expect(await stored(credentialId)).toEqual(expired);

  // The lock was released: the next attempt, with GitHub back, renews at once.
  const github = countingGithub();
  expect(await service(github.fetchImpl).tokenFor(userId)).toBe("new-access");
});
