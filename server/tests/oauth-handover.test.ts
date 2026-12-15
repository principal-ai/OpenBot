import { expect, test } from "bun:test";
import { SignJWT } from "jose";
import {
  HANDOVER_MAX_AGE_SECONDS,
  HANDOVER_SECRET_MIN,
  HandoverRefused,
  handoverFrom,
  verifyHandover,
} from "../src/oauth/handover";

const secret = "s".repeat(HANDOVER_SECRET_MIN);
const site = { issuer: "https://site.test", secret };
const audience = "https://openbot.test";
const now = new Date("2026-12-15T12:00:00Z");

/** A statement as the site would sign it, with anything changed that a test wants wrong. */
function statement(
  claims: Record<string, unknown> = {},
  options: {
    secret?: string;
    issuer?: string;
    audience?: string;
    issuedAt?: Date;
    lasts?: number;
    alg?: "HS256" | "HS512";
  } = {},
) {
  const issued = Math.floor((options.issuedAt ?? now).getTime() / 1000);
  return new SignJWT({
    login: "ada",
    email: "Ada@Example.test",
    email_verified: true,
    ...claims,
  })
    .setProtectedHeader({ alg: options.alg ?? "HS256" })
    .setIssuer(options.issuer ?? site.issuer)
    .setAudience(options.audience ?? audience)
    .setSubject(typeof claims.sub === "string" ? claims.sub : "github:101")
    .setIssuedAt(issued)
    .setExpirationTime(issued + (options.lasts ?? 120))
    .sign(new TextEncoder().encode(options.secret ?? secret));
}

test("a site is read only when all of it is set, and is named by its address unless told otherwise", () => {
  expect(handoverFrom({})).toBeNull();
  const set = {
    HANDOVER_ISSUER: " https://site.test/ ",
    HANDOVER_SECRET: secret,
    HANDOVER_AGENT_IDS: "bot-a, bot-b,,bot-a",
  };
  expect(handoverFrom(set)).toEqual({
    issuer: "https://site.test",
    secret,
    agentIds: ["bot-a", "bot-b"],
    name: "site.test",
  });
  expect(handoverFrom({ ...set, HANDOVER_NAME: " The site " })?.name).toBe(
    "The site",
  );
});

test("half a site, a short secret, or an address that is not the site's own is refused by name", () => {
  expect(() => handoverFrom({ HANDOVER_ISSUER: "https://site.test" })).toThrow(
    "must be set together",
  );
  expect(() =>
    handoverFrom({
      HANDOVER_ISSUER: "https://site.test",
      HANDOVER_SECRET: secret,
    }),
  ).toThrow("must be set together");
  const base = { HANDOVER_SECRET: secret, HANDOVER_AGENT_IDS: "bot-a" };
  expect(() =>
    handoverFrom({
      ...base,
      HANDOVER_ISSUER: "https://site.test",
      HANDOVER_SECRET: "short",
    }),
  ).toThrow(`at least ${HANDOVER_SECRET_MIN} characters`);
  for (const issuer of [
    "http://site.test",
    "site.test",
    "https://site.test/path",
  ])
    expect(() => handoverFrom({ ...base, HANDOVER_ISSUER: issuer })).toThrow(
      "https address",
    );
});

test("a statement the site signed for this server says who is signed in there", async () => {
  expect(await verifyHandover(site, await statement(), audience, now)).toEqual({
    provider: "github",
    subject: "101",
    handle: "ada",
    email: "ada@example.test",
  });
});

test("a statement signed by somebody else, for somewhere else, or too long ago is not believed", async () => {
  const refused = async (made: Promise<string> | string) =>
    expect(
      verifyHandover(site, await made, audience, now),
    ).rejects.toBeInstanceOf(HandoverRefused);
  await refused(statement({}, { secret: "x".repeat(HANDOVER_SECRET_MIN) }));
  await refused(statement({}, { issuer: "https://other.test" }));
  await refused(statement({}, { audience: "https://another-server.test" }));
  // Another way of signing with the same secret is still not the one agreed.
  await refused(statement({}, { alg: "HS512" }));
  // Ended.
  await refused(
    statement({}, { issuedAt: new Date(now.getTime() - 600_000), lasts: 120 }),
  );
  // Still inside the time it gives itself, and older than any statement is believed for.
  await refused(
    statement(
      {},
      {
        issuedAt: new Date(
          now.getTime() - (HANDOVER_MAX_AGE_SECONDS + 120) * 1000,
        ),
        lasts: 86_400,
      },
    ),
  );
  await refused("not a statement");
  await refused("");
  // One with no signature at all.
  const [, body] = (await statement()).split(".");
  await refused(`${btoa('{"alg":"none"}').replace(/=+$/, "")}.${body}.`);
});

test("a statement has to say who, by the provider's id, a handle and an address the provider verified", async () => {
  const refused = async (claims: Record<string, unknown>) =>
    expect(
      verifyHandover(site, await statement(claims), audience, now),
    ).rejects.toBeInstanceOf(HandoverRefused);
  for (const sub of [
    "101",
    "github:",
    "github:abc",
    "github:0",
    "gitlab:101",
    "github:101 ",
  ])
    await refused({ sub });
  for (const login of [undefined, "", "not a login", "-ada", 7])
    await refused({ login });
  // An address nobody verified decides nothing.
  await refused({ email_verified: false });
  await refused({ email_verified: "true" });
  await refused({ email_verified: undefined });
  for (const email of [undefined, "", "ada", "ada@", "a da@example.test"])
    await refused({ email });
});
