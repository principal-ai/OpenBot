import { expect, test } from "bun:test";
import { ClientError } from "@/lib/client";
import { apiTokenDescription, apiTokensError, botNames } from "./api-tokens";

const bots = [
  { id: "a", name: "Trail Builder" },
  { id: "b", name: "Scout" },
];
const token = {
  id: "1",
  label: "Claude Code",
  agentIds: ["a", "gone"],
  createdAt: "2026-12-01T12:00:00.000Z",
  expiresAt: "2027-03-01T12:00:00.000Z",
  canPropose: false,
  namedBotsOnly: false,
  lastUsedAt: null,
};

test("a token's Bots are named, and one no longer listed keeps its id", () => {
  expect(botNames(["a", "gone"], bots)).toBe("Trail Builder, gone");
});

test("a token for all Bots says so, with no ids", () => {
  expect(botNames(["*"], bots)).toBe("All your Bots");
});

test("a token's line says its Bots, its end and its last use", () => {
  const unused = apiTokenDescription(token, bots);
  expect(unused).toStartWith("Trail Builder, gone · expires ");
  expect(unused).toContain("2027");
  expect(unused).toEndWith(" · never used");
  expect(
    apiTokenDescription(
      { ...token, lastUsedAt: "2026-12-02T12:00:00.000Z" },
      bots,
      () => "a day ago",
    ),
  ).toEndWith(" · last used a day ago");
});

test("a token that may ask you to create things says so, and one that may not stays quiet", () => {
  expect(apiTokenDescription(token, bots)).not.toContain("create");
  expect(apiTokenDescription({ ...token, canPropose: true }, bots)).toEndWith(
    " · can ask you to create things",
  );
});

test("a token kept to its named Bots says only", () => {
  expect(
    apiTokenDescription({ ...token, namedBotsOnly: true }, bots),
  ).toStartWith("Trail Builder, gone only · expires ");
});

test("a Principal AI that offers no tokens says so, and any other failure keeps its sentence", () => {
  expect(apiTokensError(new ClientError("Not found", 404))).toBe(
    "API tokens aren't available on this Principal AI.",
  );
  expect(apiTokensError(new ClientError("Try again.", 503))).toBe("Try again.");
});
