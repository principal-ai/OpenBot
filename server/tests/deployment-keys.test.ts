import { expect, test } from "bun:test";
import { deploymentKeyFor } from "../src/plugins/deployment-keys";

/**
 * A server standing at an address the deployment holds a key for is reached with that key, so the
 * key is kept in one place. Before this the internal site's key was in the deployment's settings
 * and again in the vault, and replacing one left a Bot refused with the other.
 */

const held = [{ url: "https://internal.example.com/mcp", token: "the-key" }];

test("a server given a key, at an address the deployment holds a key for, gets the deployment's", () => {
  expect(
    deploymentKeyFor(held, {
      url: "https://internal.example.com/mcp",
      credentialId: "credential-old",
    }),
  ).toBe("the-key");
  // One address however it was typed.
  expect(
    deploymentKeyFor(held, {
      url: "https://Internal.Example.com/mcp/",
      credentialId: "credential-old",
    }),
  ).toBe("the-key");
});

test("a server nobody gave a key gets none, so adding the address is not a way to the key", () => {
  expect(
    deploymentKeyFor(held, {
      url: "https://internal.example.com/mcp",
      credentialId: null,
    }),
  ).toBeUndefined();
});

test("a server anywhere else keeps its own key", () => {
  for (const url of [
    "https://internal.example.com/other",
    "https://internal.example.com.attacker.example/mcp",
    "http://internal.example.com/mcp",
    "not an address",
  ]) {
    expect(
      deploymentKeyFor(held, { url, credentialId: "credential-own" }),
    ).toBeUndefined();
  }
  expect(
    deploymentKeyFor(undefined, {
      url: "https://internal.example.com/mcp",
      credentialId: "credential-own",
    }),
  ).toBeUndefined();
});
