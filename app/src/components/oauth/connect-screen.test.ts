import { expect, test } from "bun:test";
import { connectedAppDescription } from "../settings/connected-apps";
import { describeApp } from "./connect-screen";

const app = { name: "Claude", host: "claude.ai", verified: true, local: false };

test("Claude's own apps ask whether you started it, and any other app says where it will send you", () => {
  expect(describeApp(app)).toEqual({
    title: "Connect Claude to Principal AI",
    warning:
      "Only continue if you just chose to connect Principal AI in Claude.",
  });
  expect(
    describeApp({ ...app, name: "Helper", host: "x.example", verified: false })
      .warning,
  ).toContain("x.example");
  expect(
    describeApp({
      ...app,
      host: "127.0.0.1:3118",
      verified: false,
      local: true,
    }).warning,
  ).toContain("on your computer");
  expect(
    describeApp({
      ...app,
      name: "Principal AI",
      host: "com.example.app",
      verified: false,
      installed: true,
    }).warning,
  ).toBe(
    "This is an app installed on this device (com.example.app). Only continue if you just started signing in from it.",
  );
});

test("a connected app's line says its Bots, what it may ask, and when it last worked", () => {
  const bots = [{ id: "a", name: "Trail Builder" }];
  const base = {
    id: "g",
    clientName: "Claude",
    agentIds: ["a"],
    canPropose: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    lastUsedAt: null,
  };
  expect(connectedAppDescription(base, bots)).toBe(
    "Trail Builder · never used",
  );
  expect(
    connectedAppDescription(
      { ...base, canPropose: true, lastUsedAt: "2026-12-02T00:00:00.000Z" },
      bots,
      () => "2 hours ago",
    ),
  ).toBe(
    "Trail Builder · can ask you to create things · last used 2 hours ago",
  );
});
