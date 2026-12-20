import { expect, test } from "bun:test";
import { outlineNudge, outlineWasAsked, toldAtOnce } from "./outline-nudge";

const text = (value: string, isError = false) => ({ content: [{ type: "text", text: value }], isError });

test("only a new ask starts the Bot", () => {
  expect(outlineWasAsked(text("A Bot has been asked to outline acme/tool, which starts within 15 minutes: https://x/acme/tool/coverage"))).toBe(true);
  expect(outlineWasAsked(text("acme/tool has an outline: 14 areas."))).toBe(false);
  expect(outlineWasAsked(text("acme/tool is being outlined now."))).toBe(false);
  expect(outlineWasAsked(text("A Bot has been asked to outline acme/tool", true))).toBe(false);
  expect(outlineWasAsked(null)).toBe(false);
  expect(outlineWasAsked({})).toBe(false);
});

test("the answer says the Bot was started", () => {
  const told = toldAtOnce(text("A Bot has been asked to outline acme/tool, which starts within 15 minutes: https://x/acme/tool/coverage"));
  expect(told.content[0].text).toBe("A Bot has been asked to outline acme/tool, and it has been told to start now: https://x/acme/tool/coverage");
});

test("the Bot is told which repository, and only a plain name is passed on", () => {
  expect(outlineNudge("acme/tool")).toContain("`bun trails.js wanted acme/tool`");
  expect(outlineNudge("acme/tool`; rm -rf /")).toContain("`bun trails.js wanted`");
  expect(outlineNudge(undefined)).toContain("`bun trails.js wanted`");
});
