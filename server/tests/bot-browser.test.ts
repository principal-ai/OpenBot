import { expect, test } from "bun:test";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway, NO_BROWSER } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import { isBrowserTool } from "../src/computer/schema";

/*
 * A Bot set up without a browser (`agent_profiles.browser`).
 *
 * The Trail Builder ran 106,000 commands in a week and opened a page 900 times, nearly all of them
 * to fetch its own instructions. A tool a Bot holds is a tool it reaches for, so a Bot that only
 * reads code is handed its files and shell and nothing of the browser's. The gateway refuses the
 * call as well, for a run that began before the switch was turned off.
 */

function harness(withBrowser: boolean) {
  const reached: string[] = [];
  const gateway = createComputerGateway({
    provider: {
      name: "test",
      isolation: "per-person",
      locate: async () => "http://computer:4100",
      status: async (seat) => ({ botId: seat.botId, state: "ready" }),
      list: async () => [],
      stop: async () => ({ wasRunning: true }),
      reset: async () => ({ cleared: true }),
    },
    auditStore: { insert: async () => {} },
    policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
    hasBrowser: async (botId) => (botId === "bot" ? withBrowser : true),
    fetchImpl: (async (url: string | URL) => {
      const path = new URL(String(url)).pathname;
      reached.push(path);
      return Response.json(
        path === "/exec"
          ? {
              command: "pwd",
              exitCode: 0,
              stdout: "/workspace",
              stderr: "",
              elapsedMs: 1,
              timedOut: false,
              truncated: false,
            }
          : {
              url: "https://example.com",
              title: "Orders",
              text: "Orders",
              truncated: false,
              elapsedMs: 1,
            },
      );
    }) as unknown as typeof fetch,
  });
  return { gateway, reached };
}

const actor = { id: "owner", userId: "owner" };

const namesOf = (browser: boolean | undefined) =>
  createHeadlessComputerTools({
    gateway: harness(true).gateway,
    seat: botSeat("bot"),
    actor,
    ...(browser === undefined ? {} : { browser }),
  }).map((tool) => tool.definition.name);

test("a Bot without a browser is handed its files and shell, and nothing of the browser's", () => {
  const all = namesOf(undefined);
  expect(namesOf(true)).toEqual(all);
  expect(all).toContain("computer_navigate");
  expect(all).toContain("computer_click");

  const without = namesOf(false);
  expect(without.filter(isBrowserTool)).toEqual([]);
  expect(without).toEqual(all.filter((name) => !isBrowserTool(name)));
  for (const kept of [
    "computer_list_files",
    "computer_read_file",
    "computer_write_file",
    "computer_run_command",
  ])
    expect(without).toContain(kept);
});

test("which tools are the browser's", () => {
  for (const name of [
    "computer_navigate",
    "computer_read",
    "computer_snapshot",
    "computer_screenshot",
    "computer_click",
    "computer_type",
    "computer_key",
    "computer_scroll",
    "computer_request_help",
    "computer_request_secret",
    "computer_request_sign_in",
  ])
    expect(isBrowserTool(name)).toBe(true);
  for (const name of [
    "computer_run_command",
    "computer_read_file",
    "computer_write_file",
    "computer_list_files",
    "computer_download_file",
    "report_refusal",
    "search_trails",
  ])
    expect(isBrowserTool(name)).toBe(false);
});

test("the gateway refuses a page to a Bot without a browser, before anything reaches its computer, and still runs its commands", async () => {
  const { gateway, reached } = harness(false);
  expect(await gateway.hasBrowser("bot")).toBe(false);
  await expect(
    gateway.navigate(botSeat("bot"), actor, "https://example.com"),
  ).rejects.toThrow(NO_BROWSER);
  expect(reached).toEqual([]);

  const ran = await gateway.runCommand(botSeat("bot"), actor, {
    command: "pwd",
  });
  expect(ran.stdout).toBe("/workspace");
  expect(reached).toContain("/exec");
});

test("every other Bot keeps its browser, and so does a gateway told nothing", async () => {
  const { gateway, reached } = harness(false);
  await gateway.navigate(botSeat("other"), actor, "https://example.com");
  expect(reached).toContain("/navigate");

  const plain = createComputerGateway({
    provider: gateway.provider,
    auditStore: { insert: async () => {} },
    policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
  });
  expect(await plain.hasBrowser("bot")).toBe(true);
});
