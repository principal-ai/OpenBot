import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import { ChannelAvatar } from "@/components/channels/avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { SKINS } from "@/skins/registry";
import { settleReactWork } from "./settle-react-work";

/*
 * Bots appear as their file-city face where the active skin asks for it (`botLook: "orb"`, named
 * for the orb that face replaced). Principal AI's own look does; a skin that has not opted in keeps
 * the generated avatars it was designed with.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderAs(look: BotLook, avatar: ReactNode) {
  const queryClient = new QueryClient();
  // A duplicated Bot: a new id, the source's seed.
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    { id: "knowledge-copy", avatarSeed: "knowledge" },
  ] as never);
  return render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value={look}>{avatar}</BotLookProvider>
    </QueryClientProvider>,
  );
}

const avatars = {
  "a Bot's avatar": () => (
    <AbstractAvatar name="Knowledge" seed="knowledge" size={32} />
  ),
  "a conversation's avatar": () => (
    <ChannelAvatar participantIds={["knowledge"]} size={32} />
  ),
  "a group conversation's avatar": () => (
    <ChannelAvatar participantIds={["knowledge", "risk-analyst"]} size={32} />
  ),
};

describe.each(Object.entries(avatars))("%s", (_, Avatar) => {
  test("is the Bot's file-city face where the skin asks for it", () => {
    const view = renderAs("orb", <Avatar />);
    expect(view.container.querySelector("[data-face=bot]")).not.toBeNull();
  });

  test("is a generated avatar where it does not", () => {
    const view = renderAs("face", <Avatar />);
    expect(view.container.querySelector("svg")).not.toBeNull();
    expect(view.container.querySelector("[data-face]")).toBeNull();
  });
});

test("Principal AI's own look opts in to orbs and the skins do not", () => {
  expect(SKINS.openbot.botLook).toBe("orb");
  for (const id of ["openduet", "opendots", "openfuse"] as const) {
    expect(SKINS[id].botLook ?? "face").toBe("face");
  }
});

test("a group shows two faces", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar
      participantIds={["knowledge", "risk-analyst", "release-notes"]}
      size={32}
    />,
  );
  expect(view.container.querySelectorAll("[data-face]")).toHaveLength(2);
});

test("a conversation's face is drawn from the Bot's seed, as its own avatar is", () => {
  // The drawing itself, less the ids React gives each copy's clip path.
  const color = (view: ReturnType<typeof render>) =>
    view.container
      .querySelector<HTMLElement>("[data-face]")
      ?.innerHTML.replace(/fcba-[^"')]+/g, "");
  const own = color(
    renderAs("orb", <AbstractAvatar name="Copy" seed="knowledge" size={32} />),
  );
  cleanup();
  const inSidebar = color(
    renderAs(
      "orb",
      <ChannelAvatar participantIds={["knowledge-copy"]} size={32} />,
    ),
  );
  expect(own).toBeTruthy();
  expect(inSidebar).toBe(own);
});

test("a busy conversation keeps its working badge on a face", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar participantIds={["knowledge"]} size={32} typing />,
  );
  expect(view.getByText("Working…")).toBeTruthy();
});
