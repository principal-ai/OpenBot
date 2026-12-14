import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { BotFace, Face } from "@/components/agents/bot-face";
import { PrincipalAILogo } from "@/components/edition/openbot-logo";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(() => GlobalRegistrator.unregister());

/**
 * A Bot is drawn as its file-city face, and Principal AI as its file-city logo. Nothing is an orb.
 */

test("a Bot's face is announced once, by the Bot's name", () => {
  const view = render(<BotFace name="Expense Review" seed="expense-review" />);
  const faces = view.getAllByRole("img");
  expect(faces).toHaveLength(1);
  expect(faces[0].getAttribute("aria-label")).toBe("Expense Review");
  expect(faces[0].querySelector("svg")).not.toBeNull();
});

test("a face with no seed is Principal AI's own, and says what it is doing", () => {
  const view = render(<Face size={40} state="listening" />);
  const face = view.container.querySelector<HTMLElement>("[data-face]");
  expect(face?.dataset.face).toBe("product");
  expect(face?.dataset.state).toBe("listening");
  expect(face?.getAttribute("aria-hidden")).toBe("true");
});

test("a seeded face is that Bot's", () => {
  const view = render(<Face seed="knowledge" size={40} />);
  expect(
    view.container.querySelector<HTMLElement>("[data-face]")?.dataset.face,
  ).toBe("bot");
});

test("the logo is a drawing at the size asked for, hidden from screen readers", () => {
  const view = render(<PrincipalAILogo size={56} />);
  const logo = view.container.querySelector("svg");
  expect(logo?.getAttribute("width")).toBe("56");
  expect(logo?.getAttribute("aria-hidden")).toBe("true");
  expect(logo?.querySelector("svg rect")).not.toBeNull();
  expect(view.container.querySelector("image")).toBeNull();
});
