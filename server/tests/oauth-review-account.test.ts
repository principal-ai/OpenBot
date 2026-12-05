import { expect, test } from "bun:test";
import {
  REVIEW_MESSAGES_PER_DAY,
  REVIEW_PASSWORD_MIN,
  reviewAccountFrom,
} from "../src/oauth/review";

const password = "p".repeat(REVIEW_PASSWORD_MIN);

test("a review account is read only when all of it is set, and its address is lower-cased", () => {
  expect(reviewAccountFrom({})).toBeNull();
  expect(
    reviewAccountFrom({
      OAUTH_REVIEW_EMAIL: " Review@Example.test ",
      OAUTH_REVIEW_PASSWORD: password,
      OAUTH_REVIEW_AGENT_IDS: "bot-a, bot-b,,bot-a",
    }),
  ).toMatchObject({
    email: "review@example.test",
    password,
    agentIds: ["bot-a", "bot-b"],
    messagesPerDay: REVIEW_MESSAGES_PER_DAY,
  });
});

test("the daily message limit is the deployment's to set, within bounds, and any change of settings changes the key", () => {
  const base = {
    OAUTH_REVIEW_EMAIL: "review@example.test",
    OAUTH_REVIEW_PASSWORD: password,
    OAUTH_REVIEW_AGENT_IDS: "bot-a",
  };
  const of = (extra: Record<string, string> = {}) =>
    reviewAccountFrom({ ...base, ...extra });
  expect(of({ OAUTH_REVIEW_MESSAGES_PER_DAY: "5" })?.messagesPerDay).toBe(5);
  expect(of({ OAUTH_REVIEW_MESSAGES_PER_DAY: "5000" })?.messagesPerDay).toBe(
    200,
  );
  for (const bad of ["0", "-3", "many", "2.5"])
    expect(of({ OAUTH_REVIEW_MESSAGES_PER_DAY: bad })?.messagesPerDay).toBe(
      REVIEW_MESSAGES_PER_DAY,
    );
  // The limit is not part of what opened the grant, but the password, address and Bots are.
  expect(of()?.key).toBe(of({ OAUTH_REVIEW_MESSAGES_PER_DAY: "5" })?.key);
  expect(of()?.key).not.toBe(
    of({ OAUTH_REVIEW_PASSWORD: `${password}x` })?.key,
  );
  expect(of()?.key).not.toBe(
    of({ OAUTH_REVIEW_AGENT_IDS: "bot-a,bot-b" })?.key,
  );
});

test("half a review account, or a short password, is refused by name, which the server logs as the account being off", () => {
  expect(() =>
    reviewAccountFrom({ OAUTH_REVIEW_EMAIL: "review@example.test" }),
  ).toThrow("must be set together");
  expect(() =>
    reviewAccountFrom({
      OAUTH_REVIEW_EMAIL: "review@example.test",
      OAUTH_REVIEW_PASSWORD: password,
    }),
  ).toThrow("must be set together");
  expect(() =>
    reviewAccountFrom({
      OAUTH_REVIEW_EMAIL: "review@example.test",
      OAUTH_REVIEW_PASSWORD: "short",
      OAUTH_REVIEW_AGENT_IDS: "bot-a",
    }),
  ).toThrow(`at least ${REVIEW_PASSWORD_MIN} characters`);
});
